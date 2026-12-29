/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { refreshCloudflareVideoStatus } from '@/lib/cloudflare/streamUpload';

type PendingVideo = {
  id: string;
  title: string | null;
  description: string | null;
  username: string | null;
  hls_url: string;
  thumbnail_url: string | null;
  cloudflare_status: string;
  moderation_reason: string | null;
};

const Preview = ({ src, poster }: { src: string; poster: string | null }) => {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (element.canPlayType('application/vnd.apple.mpegurl')) {
      element.src = src;
      return;
    }
    let active = true;
    let player: { destroy: () => void } | null = null;
    void import('hls.js').then(({ default: Hls }) => {
      if (!active || !Hls.isSupported()) return;
      const hls = new Hls();
      player = hls;
      hls.loadSource(src);
      hls.attachMedia(element);
    });
    return () => {
      active = false;
      player?.destroy();
    };
  }, [src]);

  return <video ref={ref} poster={poster ?? undefined} controls playsInline preload="none" className="mt-2 max-h-80 w-full rounded-xl bg-black" />;
};

export const VideoReviewQueue = () => {
  const [videos, setVideos] = useState<PendingVideo[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any).rpc('list_pending_videos', { p_limit: 20 });
    if (error) {
      console.error('Unable to load pending videos', error);
      toast.error('Impossible de charger les vidéos à valider.');
      return;
    }
    setVideos(data ?? []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (id: string, action: () => Promise<void>, failure: string) => {
    setBusyId(id);
    try {
      await action();
      await load();
    } catch (error) {
      console.error(failure, error);
      toast.error(failure);
    } finally {
      setBusyId(null);
    }
  };

  const decide = (id: string, decision: 'approved' | 'rejected') => run(id, async () => {
    const { error } = await (supabase as any).rpc('moderate_video', { p_video_id: id, p_decision: decision });
    if (error) throw error;
    toast.success(decision === 'approved' ? 'Vidéo publiée.' : 'Vidéo refusée.');
  }, 'La décision n’a pas pu être enregistrée.');

  return (
    <section className="mt-4 space-y-3">
      <h2 className="text-lg font-bold">Vidéos à valider ({videos.length})</h2>
      {videos.map((video) => (
        <article key={video.id} className="rounded-2xl border border-border bg-card p-4">
          <p className="text-sm font-bold">{video.title}</p>
          <p className="text-xs text-muted-foreground">@{video.username ?? 'inconnu'}</p>
          {video.description && <p className="mt-1 text-xs">{video.description}</p>}
          {video.moderation_reason && <p className="mt-1 text-xs font-semibold text-amber-500">{video.moderation_reason}</p>}
          {video.cloudflare_status === 'ready'
            ? <Preview src={video.hls_url} poster={video.thumbnail_url} />
            : <p className="mt-2 text-xs text-muted-foreground">Traitement en cours.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {video.cloudflare_status === 'ready' ? (
              <Button size="sm" disabled={busyId === video.id} onClick={() => void decide(video.id, 'approved')}>Publier</Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={busyId === video.id}
                onClick={() => void run(video.id, async () => { await refreshCloudflareVideoStatus(video.id); }, 'Statut indisponible.')}>
                Vérifier le traitement
              </Button>
            )}
            <Button size="sm" variant="destructive" disabled={busyId === video.id} onClick={() => void decide(video.id, 'rejected')}>Refuser</Button>
          </div>
        </article>
      ))}
    </section>
  );
};
