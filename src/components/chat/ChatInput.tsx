import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Mic, Send, Smile, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmojiPicker } from './EmojiPicker';
import type { MediaType } from '@/hooks/useChatMessages';

interface ChatInputProps {
  onSendText: (text: string) => void;
  onSendMedia: (type: MediaType, file: Blob, duration?: number) => void;
  onTyping: () => void;
}

const formatDuration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export const ChatInput = ({ onSendText, onSendMedia, onTyping }: ChatInputProps) => {
  const [message, setMessage] = useState('');
  const [emoji, setEmoji] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const keep = useRef(false);
  const startedAt = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const stop = (send: boolean) => {
    keep.current = send;
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      const elapsed = Math.round((Date.now() - startedAt.current) / 1000);
      setSeconds(elapsed);
      if (elapsed >= 300) stop(true);
    }, 500);
    return () => window.clearInterval(timer);
  }, [recording]);

  // Quitter l'ecran coupe le micro sans envoyer.
  useEffect(() => () => stop(false), []);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm', 'audio/mp4', 'audio/ogg'].find(type => MediaRecorder.isTypeSupported(type));
      const media = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks: Blob[] = [];
      media.ondataavailable = event => chunks.push(event.data);
      media.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const duration = (Date.now() - startedAt.current) / 1000;
        setRecording(false);
        if (keep.current && duration >= 1) onSendMedia('audio', new Blob(chunks, { type: media.mimeType }), duration);
      };
      recorder.current = media;
      startedAt.current = Date.now();
      setSeconds(0);
      media.start();
      setRecording(true);
    } catch {
      toast.error('Autorise le micro pour enregistrer un message vocal');
    }
  };

  const submit = () => {
    const text = message.trim();
    if (!text) return;
    onSendText(text);
    setMessage('');
    setEmoji(false);
  };

  const pick = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/') && !file.type.startsWith('video/')) {
      toast.error('Choisis une image ou une vidéo');
      return;
    }
    onSendMedia(file.type.startsWith('image/') ? 'image' : 'video', file);
  };

  if (recording) {
    return (
      <div className="border-t border-border bg-background flex items-center gap-3 p-3">
        <Button variant="ghost" size="icon" className="text-destructive" aria-label="Annuler" onClick={() => stop(false)}>
          <Trash2 className="w-6 h-6" />
        </Button>
        <div className="flex-1 flex items-center gap-2">
          <span className="w-3 h-3 rounded-full bg-destructive animate-pulse" />
          <span className="font-mono text-foreground">{formatDuration(seconds)}</span>
        </div>
        <Button size="icon" className="rounded-full gradient-primary" aria-label="Envoyer" onClick={() => stop(true)}>
          <Send className="w-5 h-5" />
        </Button>
      </div>
    );
  }

  return (
    <div className="border-t border-border bg-background">
      {emoji && <EmojiPicker onSelect={value => setMessage(previous => previous + value)} onClose={() => setEmoji(false)} />}
      <div className="flex items-center gap-2 p-3">
        <input ref={fileInput} type="file" accept="image/*,video/*" hidden
          onChange={event => { pick(event.target.files?.[0]); event.target.value = ''; }} />
        <Button variant="ghost" size="icon" aria-label="Image ou vidéo" onClick={() => fileInput.current?.click()}>
          <ImageIcon className="w-6 h-6" />
        </Button>
        <div className="flex-1 flex items-center gap-2 bg-muted rounded-full px-4 py-2">
          <Input value={message} placeholder="Message..." maxLength={4000}
            onChange={event => { setMessage(event.target.value); onTyping(); }}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); } }}
            className="border-none bg-transparent p-0 h-auto focus-visible:ring-0" />
          <button aria-label="Emoji" onClick={() => setEmoji(value => !value)}>
            <Smile className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>
        {message.trim() ? (
          <Button size="icon" className="rounded-full gradient-primary" aria-label="Envoyer" onClick={submit}>
            <Send className="w-5 h-5" />
          </Button>
        ) : (
          <Button variant="ghost" size="icon" aria-label="Message vocal" onClick={start}>
            <Mic className="w-6 h-6" />
          </Button>
        )}
      </div>
    </div>
  );
};
