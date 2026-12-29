// Analyse d'un son envoye (audio integre a la requete, 10 Mo maximum).
import { decide, RESPONSE_SCHEMA, SOUND_PROMPT } from './videoPolicy.ts';

const toBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

// deno-lint-ignore no-explicit-any
export const moderateSound = async (admin: any, sound: any, options: {
  supabaseUrl: string; projectId: string; token: string; model: string;
}) => {
  try {
    // Uniquement nos propres fichiers.
    if (!sound.audio_url.startsWith(`${options.supabaseUrl}/storage/v1/object/public/sounds/`)) {
      throw new Error('Unexpected audio location');
    }
    const file = await fetch(sound.audio_url);
    if (!file.ok) throw new Error(`Audio download failed (${file.status})`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > 10 * 1024 * 1024) throw new Error('Audio too large');
    const mimeType = (file.headers.get('content-type') ?? 'audio/mpeg').split(';')[0].replace('audio/x-m4a', 'audio/mp4');

    const analysis = await fetch(
      `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(options.projectId)}/locations/global/publishers/google/models/${encodeURIComponent(options.model)}:generateContent`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SOUND_PROMPT }] },
          contents: [{ role: 'user', parts: [
            { inlineData: { mimeType, data: toBase64(bytes) } },
            { text: JSON.stringify({ titre: sound.title, artiste: sound.artist, licence: sound.license_type, source: sound.license_proof }) },
          ] }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
        }),
      },
    );
    if (!analysis.ok) throw new Error(`Gemini request failed (${analysis.status})`);
    const verdict = decide(await analysis.json());
    const { error } = await admin.from('sounds').update({
      status: verdict.decision === 'approved' ? 'approved' : verdict.decision === 'rejected' ? 'blocked' : 'pending',
      moderation_reason: verdict.reason,
      moderation_report: verdict.report,
      moderation_locked_until: null,
    }).eq('id', sound.id).eq('status', 'pending').eq('title', sound.title);
    if (error) throw error;
    return { sound: sound.id, decision: verdict.decision };
  } catch (error) {
    console.error('Sound moderation failed', { soundId: sound.id, error: String(error) });
    await admin.from('sounds').update({
      moderation_attempts: sound.moderation_attempts + 1,
      moderation_locked_until: new Date(Date.now() + 5 * 60_000).toISOString(),
    }).eq('id', sound.id);
    return { sound: sound.id, error: 'moderation_failed' };
  }
};
