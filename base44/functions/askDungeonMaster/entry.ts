import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { executeAskDungeonMasterPayload } from '../../shared/askDungeonMasterCore.ts';
import { characterBelongsToUser } from '../../shared/combat/authGuard.ts';

export default async function askDungeonMaster(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const payload = await req.json();
    // Trust boundary: the caller may only read their OWN campaign context.
    // Ownership is resolved from the character record, never from the payload.
    const character = payload?.character_id
      ? await base44.asServiceRole.entities.Character.get(payload.character_id).catch(() => null)
      : null;
    if (!character || !characterBelongsToUser(character, user)) {
      return Response.json({ error: 'Invalid Ask the DM request.' }, { status: 403 });
    }
    const outcome = await executeAskDungeonMasterPayload(base44, payload);
    return Response.json(outcome.body, { status: outcome.status });
  } catch {
    return Response.json({ error: 'Unable to provide that clarification.' }, { status: 500 });
  }
}