import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';
import { auditDruidAmmunitionCraftingIncident } from '../../shared/repairs/druidAmmunitionCraftingIncident.ts';
import { discoverDruidCraftingIncidentRepair } from '../../shared/repairs/druidAmmunitionCraftingRepair.ts';
import { characterBelongsToUser } from '../../shared/combat/authGuard.ts';

const protectedPair={character_id:'6a6825cd07a490fa70a46852',session_id:'6a6825edd695bd65a4322256'};
export default async function(req){
  try{
    const base44=createClientFromRequest(req),db=base44.asServiceRole;
    const user=await base44.auth.me();
    if(!user)return Response.json({error:'Unauthorized'},{status:401});
    const payload=await req.json();
    if(payload?.apply)return Response.json({error:'This incident endpoint is read-only.'},{status:405});
    if(payload?.character_id!==protectedPair.character_id||payload?.session_id!==protectedPair.session_id)return Response.json({error:'Explicit protected incident identifiers are required.'},{status:403});
    const [character,session]=await Promise.all([db.entities.Character.get(payload.character_id),db.entities.GameSession.get(payload.session_id)]);
    if(!character||!session||session.character_id!==character.id)return Response.json({error:'Incident linkage is invalid.'},{status:403});
    if(!characterBelongsToUser(character,user)&&user.role!=='admin')return Response.json({error:'Ownership required for this incident.'},{status:403});
    const guardOnly=payload?.compact===true||payload?.summary_only===true||payload?.include_incident===false||payload?.response_format==='guard_only';
    if(guardOnly){const result=await discoverDruidCraftingIncidentRepair({db,characterId:payload.character_id,sessionId:payload.session_id});return Response.json(result.body,{status:result.status});}
    return Response.json(await auditDruidAmmunitionCraftingIncident({db,character,session}));
  }catch(error){return Response.json({error:error.message||'Crafting incident audit failed.'},{status:500});}
}