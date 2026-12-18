import { normalizePwtHideAuditRequest } from './auditRequestContract.ts';
import { auditRepairNarratedProjectileRecovery, discoverNarratedProjectileRecovery, reconcileLegacyNarratedProjectileRecovery, NARRATED_PROJECTILE_RECOVERY_CONTRACT } from './narratedProjectileRecovery.ts';
import { characterBelongsToUser } from '../combat/authGuard.ts';

const compact = (body) => ({ success:body.success, mode:body.mode, request_id:body.request_id, writes:body.writes, failed_guards:body.failed_guards || [], protected_hashes:body.protected_hashes, discovery:body.discovery, error:body.error });

export async function handleNarratedProjectileRecoveryAudit({ base44, user, rawBody }) {
  // Same trust boundary as the hide/wait audit handlers: authenticated admin or
  // the record's owner, plus session↔character linkage, before any branch runs.
  if (!user) return Response.json({ error: 'Unauthorized', writes: 0 }, { status: 401 });
  const { normalized:body, diagnostics } = normalizePwtHideAuditRequest(rawBody); const contract=NARRATED_PROJECTILE_RECOVERY_CONTRACT;
  if (body.character_id) {
    const character = await base44.asServiceRole.entities.Character.get(body.character_id).catch(() => null);
    if (!character) return Response.json({ error: 'Character not found', ...diagnostics, writes: 0 }, { status: 404 });
    if (!characterBelongsToUser(character, user) && user.role !== 'admin') return Response.json({ error: 'Protected Character owner mismatch', ...diagnostics, writes: 0 }, { status: 403 });
    if (body.session_id) {
      const session = await base44.asServiceRole.entities.GameSession.get(body.session_id).catch(() => null);
      if (!session || session.character_id !== character.id) return Response.json({ error: 'Session does not belong to this character', ...diagnostics, writes: 0 }, { status: 403 });
    }
  }
  if (body.mode === 'discover') {
    if (!body.character_id || !body.session_id) return Response.json({ error:'character_id and session_id are required for discovery', ...diagnostics, writes:0 },{status:400});
    const result=await discoverNarratedProjectileRecovery({ db:base44.asServiceRole, characterId:body.character_id, sessionId:body.session_id }); return Response.json(body.compact ? compact(result.body) : result.body,{status:result.status});
  }
  if (body.incident_key && ['dry_run','apply'].includes(body.mode) && body.character_id && body.session_id) {
    const result=await reconcileLegacyNarratedProjectileRecovery({db:base44.asServiceRole,characterId:body.character_id,sessionId:body.session_id,incidentKey:body.incident_key,expectedHashes:body.expected_hashes,mode:body.mode}); return Response.json(body.compact ? compact(result.body) : result.body,{status:result.status});
  }
  const exact=body.character_id===contract.characterId&&body.session_id===contract.sessionId&&body.combat_log_id===contract.combatId;
  if (!body.request_id || !['dry_run','apply'].includes(body.mode) || !exact) return Response.json({ error:'Exact narrated-projectile incident IDs and request_id are required', ...diagnostics, writes:0 },{status:400});
  const result=await auditRepairNarratedProjectileRecovery({ db:base44.asServiceRole,scope:{characterId:body.character_id,sessionId:body.session_id,combatId:body.combat_log_id},requestId:body.request_id,mode:body.mode,expectedHashes:body.expected_hashes }); return Response.json(body.compact ? compact(result.body) : result.body,{status:result.status});
}