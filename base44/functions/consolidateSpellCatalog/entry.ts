import { createClientFromRequest } from 'npm:@base44/sdk@0.8.57';

/**
 * consolidateSpellCatalog
 *
 * The Spell entity accumulated 3,603 records for 1,329 distinct spells because
 * repeated ingestion passes (ingestSpells / ingestGameData / contentBackfill)
 * re-created every spell instead of updating it. Lookups by name therefore
 * picked an arbitrary copy: some had empty components, some carried wrong
 * schools (Cure Wounds stored as Abjuration, range "Self"), and the duplicates
 * consumed the 1,000-record window the spell page relies on.
 *
 * This function collapses each duplicate-name group into one canonical record:
 *   - every field is resolved by majority vote across the copies that have it,
 *     so an outlier copy can never win,
 *   - among copies agreeing on a value, the most descriptive spelling wins
 *     ("90 feet" over "90", "V, S, M (a morsel of food)" over "V, S, M"),
 *   - descriptions keep the longest text, since the shorter copies are truncations,
 *   - the surviving record is the most complete copy, then the newest.
 *
 * Groups with a single record are never touched. dry_run reports the plan
 * without writing. Admin only.
 */

const REQUIRED_FIELDS = ['description', 'school', 'casting_time', 'range', 'duration', 'components'];
const VOTED_TEXT_FIELDS = [
  'school', 'casting_time', 'range', 'duration', 'components', 'attack_type',
  'save_type', 'damage_type', 'damage_dice', 'higher_level_scaling',
  'visual_summary', 'effect_summary',
];
const VOTED_BOOL_FIELDS = ['concentration', 'ritual'];

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const keyOf = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

const normalizeRange = (value) => {
  const raw = keyOf(value).replace(/\s+/g, ' ');
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*(?:feet|foot|ft|miles?)?$/);
  return match ? match[1] : raw;
};

const normalizeCastingTime = (value) => keyOf(value).replace(/_/g, ' ').replace(/^1\s+/, '');

// Vote on the component letters only (V/S/M), so "V, S, M (a morsel of food)"
// agrees with "V, S, M" instead of competing with it; the longest spelling wins,
// which keeps the material component text.
const normalizeComponents = (value) => keyOf(value).split('(')[0].replace(/[^a-z]/g, '').split('').sort().join('');

const voteKey = (field, value) => {
  if (field === 'range') return normalizeRange(value);
  if (field === 'casting_time') return normalizeCastingTime(value);
  if (field === 'components') return normalizeComponents(value);
  return keyOf(value);
};

const completeness = (record) =>
  REQUIRED_FIELDS.reduce((score, field) => score + Number(text(record?.[field])), 0)
  + Number(Number.isFinite(record?.level));

/** Majority value for one text field; ties break toward the most descriptive spelling. */
const resolveTextField = (records, field) => {
  const votes = new Map();
  for (const record of records) {
    if (!text(record?.[field])) continue;
    const key = voteKey(field, record[field]);
    const entry = votes.get(key) || { count: 0, best: '' };
    entry.count += 1;
    if (record[field].trim().length > entry.best.length) entry.best = record[field].trim();
    votes.set(key, entry);
  }
  if (!votes.size) return null;
  return [...votes.values()].sort((a, b) => b.count - a.count || b.best.length - a.best.length)[0].best;
};

const resolveBoolean = (records, field) => {
  const known = records.filter((record) => typeof record?.[field] === 'boolean');
  if (!known.length) return undefined;
  return known.filter((record) => record[field] === true).length * 2 >= known.length;
};

const resolveLevel = (records) => {
  const counts = new Map();
  for (const record of records) {
    if (!Number.isFinite(record?.level)) continue;
    counts.set(record.level, (counts.get(record.level) || 0) + 1);
  }
  if (!counts.size) return undefined;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
};

const resolveClasses = (records) => {
  const votes = new Map();
  for (const record of records) {
    const list = Array.isArray(record?.classes) ? record.classes.filter(text) : [];
    if (!list.length) continue;
    const key = [...list].map(keyOf).sort().join('|');
    const entry = votes.get(key) || { count: 0, best: list };
    entry.count += 1;
    if (list.length > entry.best.length) entry.best = list;
    votes.set(key, entry);
  }
  if (!votes.size) return undefined;
  return [...votes.values()].sort((a, b) => b.count - a.count || b.best.length - a.best.length)[0].best;
};

const longestText = (records, field) => records
  .map((record) => record?.[field])
  .filter(text)
  .sort((a, b) => b.trim().length - a.trim().length)[0]?.trim() || null;

const readAllSpells = async (db) => {
  const spells = [];
  let cursor = null;
  for (let page = 0; page < 40; page += 1) {
    const result = await db.entities.Spell.filter({}, { sort: '-updated_date', limit: 500, ...(cursor ? { cursor } : {}) });
    spells.push(...result.items);
    if (!result.has_more) break;
    cursor = result.next_cursor;
  }
  return spells;
};

export default async function consolidateSpellCatalog(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin access required' }, { status: 403 });

    const payload = await req.json().catch(() => ({}));
    const dryRun = payload?.dry_run !== false;
    const db = base44.asServiceRole;

    const spells = await readAllSpells(db);
    const groups = new Map();
    for (const spell of spells) {
      const name = String(spell?.name || '').trim();
      if (!name) continue;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(spell);
    }

    const duplicateGroups = [...groups.entries()].filter(([, records]) => records.length > 1);
    const consolidated = [];
    const removalIds = [];
    const updates: Array<Record<string, unknown> & { id: string }> = [];

    for (const [name, records] of duplicateGroups) {
      const keeper = [...records].sort((a, b) =>
        completeness(b) - completeness(a)
        || String(b.description || '').length - String(a.description || '').length
        || String(b.updated_date || '').localeCompare(String(a.updated_date || ''))
        || String(a.id).localeCompare(String(b.id)),
      )[0];

      const update: Record<string, unknown> = {};
      for (const field of VOTED_TEXT_FIELDS) {
        const value = resolveTextField(records, field);
        if (value && value !== keeper[field]) update[field] = value;
      }
      const description = longestText(records, 'description');
      if (description && description !== keeper.description) update.description = description;
      for (const field of VOTED_BOOL_FIELDS) {
        const value = resolveBoolean(records, field);
        if (typeof value === 'boolean' && value !== keeper[field]) update[field] = value;
      }
      const level = resolveLevel(records);
      if (Number.isFinite(level) && level !== keeper.level) update.level = level;
      const classes = resolveClasses(records);
      if (classes && JSON.stringify(classes) !== JSON.stringify(keeper.classes || [])) update.classes = classes;

      if (Object.keys(update).length) updates.push({ id: keeper.id, ...update });
      const removed = records.filter((record) => record.id !== keeper.id).map((record) => record.id);
      removalIds.push(...removed);
      consolidated.push({ name, keep_id: keeper.id, removed: removed.length, fields_repaired: Object.keys(update) });
    }

    if (dryRun) {
      return Response.json({
        dry_run: true,
        total_spell_records: spells.length,
        distinct_spell_names: groups.size,
        duplicate_groups: duplicateGroups.length,
        records_to_remove: removalIds.length,
        records_to_repair: consolidated.filter((entry) => entry.fields_repaired.length).length,
        sample: consolidated.slice(0, 8),
      });
    }

    // Repairs go out in bulk: one call per 500 records instead of one per record,
    // which otherwise exhausts the 210-per-minute entity_update budget and aborts
    // the run partway through. Repairs are written before any deletion, so a
    // partial run can never leave a name with no canonical record.
    let repaired = 0;
    for (let index = 0; index < updates.length; index += 500) {
      const batch = updates.slice(index, index + 500);
      await db.entities.Spell.bulkUpdate(batch);
      repaired += batch.length;
    }

    let removed = 0;
    for (let index = 0; index < removalIds.length; index += 200) {
      const batch = removalIds.slice(index, index + 200);
      await db.entities.Spell.deleteMany({ id: { $in: batch } });
      removed += batch.length;
    }

    const remaining = await readAllSpells(db);
    const remainingGroups = new Map();
    for (const spell of remaining) {
      const name = String(spell?.name || '').trim();
      remainingGroups.set(name, (remainingGroups.get(name) || 0) + 1);
    }
    const stillDuplicated = [...remainingGroups.values()].filter((count) => count > 1).length;
    const stillIncomplete = remaining.filter((spell) =>
      !text(spell.components) || !text(spell.range) || !text(spell.duration)
      || !text(spell.school) || !Number.isFinite(spell.level) || !text(spell.description),
    ).length;

    return Response.json({
      dry_run: false,
      records_repaired: repaired,
      records_removed: removed,
      remaining_spell_records: remaining.length,
      remaining_distinct_names: remainingGroups.size,
      remaining_duplicate_groups: stillDuplicated,
      remaining_incomplete_records: stillIncomplete,
    });
  } catch (error) {
    return Response.json({ error: error.message || 'Spell catalog consolidation failed' }, { status: 500 });
  }
}