import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Video, VideoOff } from 'lucide-react';
import type { ICameraVideoTrack, IMicrophoneAudioTrack } from 'agora-rtc-sdk-ng';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';
import type { CallKind } from './callContext';

interface CallScreenProps {
  callId: string;
  kind: CallKind;
  name: string;
  accepted: boolean;
  onHangUp: () => void;
}

/** Connexion Agora d'un appel prive. */
export const CallScreen = ({ callId, kind, name, accepted, onHangUp }: CallScreenProps) => {
  const remoteRef = useRef<HTMLDivElement>(null);
  const localRef = useRef<HTMLDivElement>(null);
  const micRef = useRef<IMicrophoneAudioTrack | null>(null);
  const camRef = useRef<ICameraVideoTrack | null>(null);
  const hangUpRef = useRef(onHangUp);
  hangUpRef.current = onHangUp;
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(true);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    let active = true;
    let cleanup = () => {};
    void (async () => {
      try {
        const [{ default: AgoraRTC }, { data, error }] = await Promise.all([
          import('agora-rtc-sdk-ng'),
          supabase.functions.invoke('get-agora-token', { body: { callId } }),
        ]);
        if (error || !data?.token) throw new Error('Service d’appel indisponible');
        if (!active) return;
        const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
        cleanup = () => {
          micRef.current?.close();
          camRef.current?.close();
          micRef.current = null;
          camRef.current = null;
          void client.leave();
        };
        client.on('user-published', async (user, type) => {
          await client.subscribe(user, type);
          if (type === 'audio') user.audioTrack?.play();
          if (type === 'video' && remoteRef.current) user.videoTrack?.play(remoteRef.current);
        });
        client.on('token-privilege-will-expire', async () => {
          const renewed = await supabase.functions.invoke('get-agora-token', { body: { callId } });
          if (renewed.data?.token) await client.renewToken(renewed.data.token);
        });
        await client.join(data.appId, data.channel, data.token, data.uid);
        if (!active) { void client.leave(); return; }
        const microphone = await AgoraRTC.createMicrophoneAudioTrack();
        const camera = kind === 'video' ? await AgoraRTC.createCameraVideoTrack() : null;
        if (!active) { microphone.close(); camera?.close(); return; }
        micRef.current = microphone;
        camRef.current = camera;
        if (camera && localRef.current) camera.play(localRef.current);
        await client.publish(camera ? [microphone, camera] : [microphone]);
      } catch (error) {
        console.error('Call failed', error);
        if (active) {
          toast.error(error instanceof Error ? error.message : 'Appel impossible');
          hangUpRef.current();
        }
      }
    })();
    return () => { active = false; cleanup(); };
  }, [callId, kind]);

  useEffect(() => {
    if (!accepted) return;
    const timer = window.setInterval(() => setSeconds(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [accepted]);

  const toggleMic = async () => { await micRef.current?.setEnabled(!mic); setMic(!mic); };
  const toggleCam = async () => { await camRef.current?.setEnabled(!cam); setCam(!cam); };

  return (
    <div className="fixed inset-0 z-[100] bg-background flex flex-col">
      <div ref={remoteRef} className="flex-1 bg-black" />
      <div className="absolute top-12 inset-x-0 text-center">
        <p className="text-lg font-bold text-white drop-shadow">{name}</p>
        <p className="text-sm text-white/80 drop-shadow">
          {accepted ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : 'Appel en cours…'}
        </p>
      </div>
      <div ref={localRef} className={cn('absolute right-3 top-28 w-28 h-40 rounded-xl overflow-hidden', kind !== 'video' && 'hidden')} />
      <div className="absolute bottom-10 inset-x-0 flex justify-center gap-5">
        <button aria-label="Micro" onClick={toggleMic} className="w-14 h-14 rounded-full bg-muted flex items-center justify-center">
          {mic ? <Mic className="w-6 h-6" /> : <MicOff className="w-6 h-6" />}
        </button>
        {kind === 'video' && (
          <button aria-label="Caméra" onClick={toggleCam} className="w-14 h-14 rounded-full bg-muted flex items-center justify-center">
            {cam ? <Video className="w-6 h-6" /> : <VideoOff className="w-6 h-6" />}
          </button>
        )}
        <button aria-label="Raccrocher" onClick={onHangUp} className="w-14 h-14 rounded-full bg-destructive flex items-center justify-center">
          <PhoneOff className="w-6 h-6 text-destructive-foreground" />
        </button>
      </div>
    </div>
  );
};
