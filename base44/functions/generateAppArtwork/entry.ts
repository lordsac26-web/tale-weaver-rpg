import { createClientFromRequest } from 'npm:@base44/sdk@0.8.57';

/**
 * Narrow, app-specific image generation for the two places the game needs it:
 * a character portrait and a scene visualization. The browser never calls the
 * Core integration directly, so image credits can only be spent by a signed-in
 * player, through this one operation pair.
 */
const ARTWORK_KINDS = new Set(['portrait', 'scene']);
const MAX_PROMPT_LENGTH = 1200;

export default async function generateAppArtwork(req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { kind, prompt } = await req.json().catch(() => ({}));
    if (!ARTWORK_KINDS.has(kind)) return Response.json({ error: 'Unknown artwork kind' }, { status: 400 });

    const text = String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_LENGTH);
    if (!text) return Response.json({ error: 'A prompt is required' }, { status: 400 });

    const result = await base44.asServiceRole.integrations.Core.GenerateImage({ prompt: text });
    if (!result?.url) return Response.json({ error: 'Image generation returned no image' }, { status: 502 });
    return Response.json({ url: result.url });
  } catch (error) {
    return Response.json({ error: error.message || 'Image generation failed' }, { status: 500 });
  }
}