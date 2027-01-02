import { useCallback, useEffect, useRef, useState } from 'react';
import { Flag, Music, Pause, Play, Search, Star, Upload } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/useAuth';
import { attachAudio, listSounds, reportSound, setFavorite, type Sound, type SoundFilter } from '@/lib/sounds';
import { SoundUpload } from './SoundUpload';

const tabs: { id: SoundFilter; label: string }[] = [
  { id: 'popular', label: 'Populaires' },
  { id: 'recent', label: 'Récents' },
  { id: 'favorites', label: 'Favoris' },
  { id: 'mine', label: 'Mes sons' },
];

export const SoundBrowser = ({ onSelect, selectedId }: { onSelect?: (sound: Sound) => void; selectedId?: string }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [filter, setFilter] = useState<SoundFilter>('popular');
  const [search, setSearch] = useState('');
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState<Sound | null>(null);
  const [uploading, setUploading] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setFailed(false);
    try {
      const result = await listSounds(filter, search);
      if (request.current === id) setSounds(result);
    } catch {
      if (request.current === id) setFailed(true);
    } finally {
      if (request.current === id) setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 300);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!playing?.audio_url) return;
    const audio = new Audio();
    audio.onended = () => setPlaying(null);
    const detach = attachAudio(audio, playing.audio_url);
    audio.oncanplay = () => { void audio.play().catch(() => { toast.error('Lecture impossible'); setPlaying(null); }); };
    return detach;
  }, [playing]);

  const toggleFavorite = async (sound: Sound) => {
    if (!user) { toast.error('Connecte-toi pour ajouter un favori'); return; }
    try {
      await setFavorite(sound.id, user.id, !sound.is_favorite);
      await load();
    } catch {
      toast.error('Favori non enregistré');
    }
  };

  const report = async (sound: Sound) => {
    if (!user) return;
    const reason = window.prompt('Pourquoi signales-tu ce son ? (droits d’auteur, contenu interdit…)');
    if (!reason) return;
    try {
      await reportSound(sound.id, user.id, reason.trim());
      toast.success('Signalement envoyé');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Signalement impossible');
    }
  };

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Titre, artiste, catégorie"
          className="w-full pl-10 pr-4 py-2.5 bg-muted rounded-full text-sm focus:outline-none" />
      </div>
      <div className="flex gap-2 overflow-x-auto hide-scrollbar">
        {tabs.map(tab => (
          <button key={tab.id} onClick={() => { setFilter(tab.id); setLoading(true); }}
            className={cn('px-4 py-2 rounded-full whitespace-nowrap text-sm font-medium',
              filter === tab.id ? 'gradient-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
            {tab.label}
          </button>
        ))}
      </div>
      {user && (
        <button onClick={() => setUploading(value => !value)} className="flex items-center gap-2 text-sm font-semibold text-primary">
          <Upload className="w-4 h-4" /> Ajouter mon son
        </button>
      )}
      {uploading && <SoundUpload onDone={() => { setUploading(false); setFilter('mine'); void load(); }} />}

      {loading ? <p className="py-8 text-center text-sm text-muted-foreground">Chargement…</p>
        : failed ? <button onClick={load} className="w-full py-8 text-sm text-muted-foreground">Erreur. Toucher pour réessayer.</button>
        : sounds.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Aucun son ici.</p>
        : sounds.map(sound => (
          <div key={sound.id} className={cn('flex items-center gap-3 p-3 rounded-xl bg-muted/50', selectedId === sound.id && 'ring-1 ring-primary')}>
            <button disabled={!sound.audio_url} aria-label="Écouter"
              onClick={() => setPlaying(playing?.id === sound.id ? null : sound)}
              className="w-11 h-11 rounded-lg gradient-primary flex items-center justify-center shrink-0 disabled:opacity-40">
              {!sound.audio_url ? <Music className="w-5 h-5 text-primary-foreground" />
                : playing?.id === sound.id ? <Pause className="w-5 h-5 text-primary-foreground" />
                : <Play className="w-5 h-5 text-primary-foreground" />}
            </button>
            <button className="flex-1 min-w-0 text-left"
              onClick={() => (onSelect && sound.available ? onSelect(sound) : navigate(`/sounds/${sound.id}`))}>
              <p className="text-sm font-medium text-foreground truncate">{sound.title}</p>
              <p className="text-xs text-muted-foreground truncate">
                {sound.artist ?? 'Artiste inconnu'} · {sound.uses_total} vidéo{sound.uses_total > 1 ? 's' : ''}
              </p>
              {sound.status !== 'approved' && (
                <p className="text-xs text-amber-400">
                  {sound.status === 'pending' ? 'En cours d’analyse' : `Refusé : ${sound.moderation_reason ?? 'droits ou règles'}`}
                </p>
              )}
            </button>
            <button aria-label="Favori" onClick={() => toggleFavorite(sound)} className="p-1">
              <Star className={cn('w-5 h-5', sound.is_favorite ? 'text-amber-400 fill-amber-400' : 'text-muted-foreground')} />
            </button>
            {user && sound.creator_id !== user.id && (
              <button aria-label="Signaler" onClick={() => report(sound)} className="p-1">
                <Flag className="w-4 h-4 text-muted-foreground" />
              </button>
            )}
          </div>
        ))}
    </div>
  );
};
