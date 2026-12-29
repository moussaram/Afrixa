import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { listSounds, moderateSound, type Sound } from '@/lib/sounds';

export const SoundReview = () => {
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setSounds(await listSounds('review')); } catch { toast.error('Sons à vérifier indisponibles'); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const decide = async (sound: Sound, decision: 'approved' | 'blocked') => {
    setBusy(true);
    try {
      await moderateSound(sound.id, decision, decision === 'blocked' ? 'Droits d’auteur ou règles' : '');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action impossible');
    } finally {
      setBusy(false);
    }
  };

  if (!sounds.length) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-bold text-foreground">Sons à vérifier ({sounds.length})</h2>
      {sounds.map(sound => (
        <div key={sound.id} className="p-3 rounded-2xl bg-card/30 border border-border/20 space-y-2">
          <p className="text-sm font-semibold text-foreground">{sound.title} · {sound.artist}</p>
          {sound.moderation_reason && <p className="text-xs text-amber-400">{sound.moderation_reason}</p>}
          {sound.reports && <p className="text-xs text-red-400">Signalements : {sound.reports}</p>}
          {sound.license_proof && <p className="text-xs text-muted-foreground">Licence : {sound.license_proof}</p>}
          {sound.audio_url && !sound.audio_url.includes('.m3u8') && <audio controls preload="none" src={sound.audio_url} className="w-full" />}
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => decide(sound, 'approved')} className="flex-1 py-2 rounded-lg bg-emerald-500/10 text-emerald-400 text-xs font-semibold">Autoriser</button>
            <button disabled={busy} onClick={() => decide(sound, 'blocked')} className="flex-1 py-2 rounded-lg bg-red-500/10 text-red-400 text-xs font-semibold">Retirer</button>
          </div>
        </div>
      ))}
    </section>
  );
};
