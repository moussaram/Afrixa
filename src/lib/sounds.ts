/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabase } from '@/integrations/supabase/client';

const db = supabase as any;

export interface Sound {
  id: string;
  title: string;
  artist: string | null;
  type: 'music' | 'original' | 'effect';
  category: string | null;
  audio_url: string | null;
  duration: number | null;
  status: 'pending' | 'approved' | 'blocked';
  license_type: string;
  license_proof: string | null;
  allow_reuse: boolean;
  creator_id: string | null;
  moderation_reason: string | null;
  reports: string | null;
  uses_total: number;
  uses_week: number;
  is_favorite: boolean;
  available: boolean;
}

export type SoundFilter = 'popular' | 'recent' | 'favorites' | 'mine' | 'review';

export const listSounds = async (filter: SoundFilter, search = '', soundId?: string): Promise<Sound[]> => {
  const { data, error } = await db.rpc('list_sounds', { p_filter: filter, p_search: search, p_sound_id: soundId ?? null });
  if (error) throw new Error(error.message);
  return data ?? [];
};

export const setFavorite = async (soundId: string, userId: string, favorite: boolean) => {
  const { error } = favorite
    ? await db.from('sound_favorites').insert({ user_id: userId, sound_id: soundId })
    : await db.from('sound_favorites').delete().eq('user_id', userId).eq('sound_id', soundId);
  if (error) throw new Error(error.message);
};

export const reportSound = async (soundId: string, userId: string, reason: string) => {
  const { error } = await db.from('sound_reports').insert({ sound_id: soundId, reporter_id: userId, reason });
  if (error) throw new Error(error.code === '23505' ? 'Tu as déjà signalé ce son' : 'Signalement impossible (5 caractères minimum)');
};

export const moderateSound = async (soundId: string, decision: 'approved' | 'blocked', reason: string) => {
  const { error } = await db.rpc('moderate_sound', { p_sound_id: soundId, p_decision: decision, p_reason: reason || null });
  if (error) throw new Error(error.message);
};

const audioDuration = (file: File) => new Promise<number>((resolve, reject) => {
  const audio = new Audio();
  const url = URL.createObjectURL(file);
  audio.preload = 'metadata';
  audio.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(audio.duration); };
  audio.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Fichier audio illisible')); };
  audio.src = url;
});

export const uploadSound = async (input: {
  file: File; title: string; artist: string; category: string;
  license: 'own_creation' | 'royalty_free'; proof: string; allowReuse: boolean; userId: string;
}) => {
  const { file, userId } = input;
  if (file.size > 10 * 1024 * 1024) throw new Error('10 Mo maximum');
  const duration = await audioDuration(file);
  if (!(duration >= 1 && duration <= 600)) throw new Error('Durée entre 1 seconde et 10 minutes');
  const extension = (file.name.split('.').pop() || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${userId}/${crypto.randomUUID()}.${extension}`;
  const { error: uploadError } = await supabase.storage.from('sounds').upload(path, file, { contentType: file.type });
  if (uploadError) throw new Error('Envoi du fichier impossible (MP3, M4A, AAC, WAV ou OGG)');
  const { error } = await db.from('sounds').insert({
    title: input.title.trim(), artist: input.artist.trim() || null, category: input.category,
    type: 'music', audio_url: supabase.storage.from('sounds').getPublicUrl(path).data.publicUrl,
    duration, creator_id: userId, license_type: input.license, license_proof: input.proof.trim() || null,
    rights_accepted_at: new Date().toISOString(), allow_reuse: input.allowReuse,
  });
  if (error) throw new Error(error.message);
};

/** Branche un fichier audio ou un flux HLS (son original) sur un element audio. */
export const attachAudio = (audio: HTMLAudioElement, url: string): (() => void) => {
  let destroyed = false;
  let hls: { destroy: () => void } | null = null;
  if (!url.includes('.m3u8') || audio.canPlayType('application/vnd.apple.mpegurl')) {
    audio.src = url;
  } else {
    void import('hls.js').then(({ default: Hls }) => {
      if (destroyed || !Hls.isSupported()) return;
      const player = new Hls();
      hls = player;
      player.loadSource(url);
      player.attachMedia(audio);
    });
  }
  return () => {
    destroyed = true;
    hls?.destroy();
    audio.pause();
    audio.removeAttribute('src');
  };
};
