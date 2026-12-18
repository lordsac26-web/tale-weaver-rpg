import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import { handleNarratedProjectileRecoveryAudit } from '../../shared/repairs/narratedProjectileRecoveryEndpoint.ts';

export default async function auditRepairLatestNarratedProjectileRecovery(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized', writes: 0 }, { status: 401 });
    const rawBody = await req.json().catch(() => ({}));
    return await handleNarratedProjectileRecoveryAudit({ base44, user, rawBody });
  }
  catch (error) { return Response.json({ error:error.message || 'Narrated projectile recovery audit failed', writes:0 },{status:500}); }
}