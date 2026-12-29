/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from 'react';
import { ArrowLeft, Play } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { attachAudio, listSounds, type Sound } from '@/lib/sounds';
import { SoundBrowser } from '@/components/sounds/SoundBrowser';

const SoundDetail = ({ soundId }: { soundId: string }) => {
  const navigate = useNavigate();
  const [sound, setSound] = useState<Sound | null>(null);
  const [videos, setVideos] = useState<{ id: string; thumbnail_url: string | null; title: string | null }[]>([]);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    void Promise.all([
      listSounds('popular', '', soundId),
      (supabase as any).from('videos').select('id, thumbnail_url, title').eq('sound_id', soundId)
        .eq('is_published', true).order('created_at', { ascending: false }).limit(60),
    ]).then(([sounds, result]) => {
      setSound(sounds[0] ?? null);
      setVideos(result.data ?? []);
    }).finally(() => setLoading(false));
  }, [soundId]);

  useEffect(() => {
    if (!playing || !sound?.audio_url) return;
    const audio = new Audio();
    audio.onended = () => setPlaying(false);
    audio.oncanplay = () => { void audio.play().catch(() => setPlaying(false)); };
    return attachAudio(audio, sound.audio_url);
  }, [playing, sound]);

  if (loading) return <p className="text-sm text-muted-foreground">Chargement…</p>;
  if (!sound) return <p className="text-sm text-muted-foreground">Son indisponible.</p>;

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold text-foreground">{sound.title}</h2>
      <p className="text-sm text-muted-foreground">
        {sound.artist} · {sound.uses_total} vidéo(s), dont {sound.uses_week} cette semaine
      </p>
      <div className="flex gap-2">
        <button disabled={!sound.audio_url} onClick={() => setPlaying(value => !value)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-muted text-sm font-semibold disabled:opacity-50">
          <Play className="w-4 h-4" /> {playing ? 'Arrêter' : 'Écouter'}
        </button>
        {sound.available && sound.allow_reuse && (
          <button onClick={() => navigate(`/create?sound=${sound.id}`)}
            className="px-4 py-2 rounded-xl gradient-primary text-primary-foreground text-sm font-semibold">
            Utiliser ce son
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {videos.map(video => (
          <div key={video.id} className="aspect-[3/4] rounded-lg overflow-hidden bg-muted">
            {video.thumbnail_url && <img loading="lazy" src={video.thumbnail_url} alt={video.title ?? ''} className="w-full h-full object-cover" />}
          </div>
        ))}
      </div>
    </div>
  );
};

const Sounds = () => {
  const navigate = useNavigate();
  const { soundId } = useParams();
  return (
    <main className="min-h-screen bg-background px-4 pb-24 pt-4">
      <header className="flex items-center gap-3 mb-4">
        <button onClick={() => navigate(-1)} className="p-1"><ArrowLeft className="w-6 h-6 text-foreground" /></button>
        <h1 className="text-2xl font-black text-foreground">Sons</h1>
      </header>
      {soundId ? <SoundDetail key={soundId} soundId={soundId} /> : <SoundBrowser />}
    </main>
  );
};

export default Sounds;
