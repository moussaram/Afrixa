// Appelee chaque minute par pg_cron : analyse une video en attente.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cloudflareStreamRequest, videoUidPattern } from '../_shared/cloudflare.ts';
import { googleAccessToken } from '../_shared/google.ts';
import { moderateSound } from '../_shared/moderateSound.ts';
import { decide, PROMPT, RESPONSE_SCHEMA } from '../_shared/videoPolicy.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const secret = Deno.env.get('MODERATION_CRON_SECRET');
  if (!secret || req.headers.get('x-afrixa-cron-secret') !== secret) return json({ error: 'unauthorized' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const accountJson = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_JSON');
  const bucket = Deno.env.get('MODERATION_GCS_BUCKET');
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash';
  if (!supabaseUrl || !serviceRole || !accountJson || !bucket) return json({ error: 'moderation_unavailable' }, 503);

  const admin = createClient(supabaseUrl, serviceRole, { auth: { persistSession: false, autoRefreshToken: false } });
  // Un son en attente par appel, en plus de la video.
  const { data: sounds, error: soundError } = await admin.rpc('claim_sound_for_moderation');
  if (soundError) console.error('Unable to claim a sound', soundError);
  if (sounds?.[0]) {
    try {
      const account = JSON.parse(accountJson) as Record<string, string>;
      await moderateSound(admin, sounds[0], {
        supabaseUrl, projectId: account.project_id, token: await googleAccessToken(account), model,
      });
    } catch (error) {
      console.error('Sound moderation unavailable', String(error));
    }
  }

  const { data: claimed, error: claimError } = await admin.rpc('claim_video_for_moderation');
  if (claimError) return json({ error: 'claim_failed' }, 500);
  const video = claimed?.[0];
  if (!video) return json({ processed: 0 });

  // Libere la video : elle sera reprise dans une minute.
  const later = async (state: string) => {
    await admin.from('videos')
      .update({ moderation_locked_until: new Date(Date.now() + 60_000).toISOString() }).eq('id', video.id);
    return json({ processed: 0, state });
  };

  try {
    const uid = video.cloudflare_uid as string;
    if (!videoUidPattern.test(uid)) throw new Error('Invalid video uid');

    if (video.cloudflare_status !== 'ready') {
      const { body } = await cloudflareStreamRequest(`/${uid}`);
      const result = body.result as any;
      const state = result?.status?.state === 'error' ? 'error' : result?.readyToStream === true ? 'ready' : null;
      if (state) {
        const duration = Number(result.duration);
        const valid = state === 'ready' && duration >= 14.5 && duration <= 600;
        const { error } = await admin.from('videos')
          .update({ cloudflare_status: valid ? 'ready' : 'error' }).eq('id', video.id);
        if (error) throw error;
      }
      return await later('processing');
    }

    // Copie MP4 temporaire chez Cloudflare (idempotent si elle existe deja).
    const { body: downloadBody } = await cloudflareStreamRequest(`/${uid}/downloads`, { method: 'POST' });
    const download = (downloadBody.result as any)?.default;
    if (download?.status !== 'ready') return await later('preparing_file');

    const account = JSON.parse(accountJson) as Record<string, string>;
    const token = await googleAccessToken(account);
    const authorization = { Authorization: `Bearer ${token}` };
    const objectName = `moderation/${video.id}.mp4`;
    const objectUrl = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectName)}`;

    // Gemini n'accepte que 15 Mio par URL publique : transfert en flux vers Cloud Storage.
    const source = await fetch(download.url);
    if (!source.ok || !source.body) throw new Error(`Video download failed (${source.status})`);
    const upload = await fetch(
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(objectName)}`,
      { method: 'POST', headers: { ...authorization, 'Content-Type': 'video/mp4' }, body: source.body, duplex: 'half' } as RequestInit,
    );
    if (!upload.ok) throw new Error(`Cloud Storage upload failed (${upload.status})`);

    let response: unknown;
    try {
      const analysis = await fetch(
        `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/locations/global/publishers/google/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: PROMPT }] },
            contents: [{ role: 'user', parts: [
              { fileData: { mimeType: 'video/mp4', fileUri: `gs://${bucket}/${objectName}` } },
              { text: JSON.stringify({ titre: video.title, description: video.description, lieu: video.location_name }) },
            ] }],
            generationConfig: { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
          }),
        },
      );
      if (!analysis.ok) throw new Error(`Gemini request failed (${analysis.status})`);
      response = await analysis.json();
    } finally {
      await fetch(objectUrl, { method: 'DELETE', headers: authorization }).catch(() => {});
      await cloudflareStreamRequest(`/${uid}/downloads`, { method: 'DELETE' }).catch(() => {});
    }

    const verdict = decide(response);
    const { data: applied, error: applyError } = await admin.rpc('apply_video_moderation', {
      p_video_id: video.id,
      p_decision: verdict.decision,
      p_reason: verdict.reason,
      p_report: { ...verdict.report, model },
      p_title: video.title,
      p_description: video.description,
      p_location: video.location_name,
    });
    if (applyError) throw applyError;
    return json({ processed: applied ? 1 : 0, decision: verdict.decision });
  } catch (error) {
    // Jamais de publication en cas d'erreur. Apres 5 echecs : file des moderateurs.
    console.error('Video moderation failed', { videoId: video.id, error: String(error) });
    await admin.from('videos').update({
      moderation_attempts: video.moderation_attempts + 1,
      moderation_reason: video.moderation_attempts >= 4 ? 'Analyse automatique impossible' : null,
      moderation_locked_until: new Date(Date.now() + 5 * 60_000).toISOString(),
    }).eq('id', video.id);
    return json({ error: 'moderation_failed' }, 502);
  }
});
