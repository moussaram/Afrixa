/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState, type RefObject } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { attachAudio } from '@/lib/sounds';

export interface VideoSound {
  id: string;
  title: string;
  artist: string | null;
  audio_url: string | null;
  is_original: boolean;
  volume: number;
  blocked: boolean;
}

/** Identifie le son d'une video et le joue en meme temps qu'elle. */
export const useVideoSound = (videoId: string, videoRef: RefObject<HTMLVideoElement>, isActive: boolean) => {
  const [sound, setSound] = useState<VideoSound | null>(null);

  useEffect(() => {
    if (!isActive || !/^[0-9a-f-]{36}$/i.test(videoId)) return;
    let current = true;
    void (supabase as any).rpc('video_sound', { p_video_id: videoId })
      .then(({ data }: { data: VideoSound[] | null }) => { if (current) setSound(data?.[0] ?? null); });
    return () => { current = false; };
  }, [videoId, isActive]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !isActive || !sound) return;

    // Son retire pour une question de droits : la video reste muette.
    if (sound.blocked) {
      // muted plutot que volume : iOS ignore video.volume.
      const silence = () => { if (!video.muted) video.muted = true; };
      silence();
      video.addEventListener('volumechange', silence);
      return () => video.removeEventListener('volumechange', silence);
    }
    if (sound.is_original || !sound.audio_url) return;

    const audio = new Audio();
    audio.loop = true;
    audio.volume = sound.volume / 100;
    const detach = attachAudio(audio, sound.audio_url);
    video.volume = (100 - sound.volume) / 100;
    const sync = () => {
      audio.muted = video.muted;
      audio.playbackRate = video.playbackRate;
      if (video.paused || video.muted) audio.pause();
      else void audio.play().catch(() => {});
    };
    const restart = () => { if (video.currentTime < 0.3) audio.currentTime = 0; };
    const events = ['play', 'pause', 'volumechange', 'ratechange'];
    events.forEach(name => video.addEventListener(name, sync));
    video.addEventListener('seeked', restart);
    sync();
    return () => {
      events.forEach(name => video.removeEventListener(name, sync));
      video.removeEventListener('seeked', restart);
      video.volume = 1;
      detach();
    };
  }, [sound, isActive, videoRef]);

  return sound;
};
