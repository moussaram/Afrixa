import { useEffect, useState } from 'react';
import { Check, CheckCheck, Clock, MoreHorizontal, Phone } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { supabase } from '@/integrations/supabase/client';
import { CHAT_BUCKET, type MessageRow } from '@/hooks/useChatMessages';
import { cn } from '@/lib/utils';

const useSignedUrl = (path: string | null) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!path || path.startsWith('http')) { setUrl(path); return; }
    let active = true;
    void supabase.storage.from(CHAT_BUCKET).createSignedUrl(path, 3600)
      .then(({ data }) => { if (active) setUrl(data?.signedUrl ?? null); });
    return () => { active = false; };
  }, [path]);
  return url;
};

const Content = ({ message }: { message: MessageRow }) => {
  const url = useSignedUrl(message.media_url);
  if (message.is_deleted) return <p className="text-sm italic opacity-70">Message supprimé</p>;
  if (message.type === 'call') {
    return <p className="text-sm flex items-center gap-2"><Phone className="w-4 h-4" />{message.content}</p>;
  }
  if (message.type !== 'text' && !url) {
    return <p className="text-sm opacity-70">{message._state === 'failed' ? 'Fichier non envoyé' : 'Chargement du fichier…'}</p>;
  }
  if (message.type === 'image') {
    return <a href={url!} target="_blank" rel="noreferrer"><img src={url!} alt="Image" loading="lazy" className="rounded-lg max-w-[220px]" /></a>;
  }
  if (message.type === 'video') return <video src={url!} controls playsInline preload="metadata" className="rounded-lg max-w-[220px]" />;
  if (message.type === 'audio') return <audio src={url!} controls preload="metadata" className="w-56 h-10" />;
  return <p className="text-sm whitespace-pre-wrap break-words">{message.content}</p>;
};

const Status = ({ message }: { message: MessageRow }) => {
  if (message._state === 'sending') return <span className="flex items-center gap-1"><Clock className="w-3 h-3" />Envoi</span>;
  if (message._state === 'failed') return <span className="text-destructive font-semibold">Échec</span>;
  if (message.read_at) return <span className="flex items-center gap-1"><CheckCheck className="w-3 h-3 text-accent" />Lu</span>;
  if (message.delivered_at) return <span className="flex items-center gap-1"><CheckCheck className="w-3 h-3" />Reçu</span>;
  return <span className="flex items-center gap-1"><Check className="w-3 h-3" />Envoyé</span>;
};

interface MessageBubbleProps {
  message: MessageRow;
  isOwn: boolean;
  onDelete: (message: MessageRow, forEveryone: boolean) => void;
}

export const MessageBubble = ({ message, isOwn, onDelete }: MessageBubbleProps) => (
  <div className={cn('flex items-center gap-1 px-4', isOwn ? 'flex-row-reverse' : 'flex-row')}>
    <div className={cn('max-w-[78%] rounded-2xl px-4 py-2',
      isOwn ? 'bg-primary text-primary-foreground rounded-br-sm' : 'bg-muted text-foreground rounded-bl-sm')}>
      <Content message={message} />
      <div className={cn('flex items-center gap-1 mt-1 text-[10px] opacity-80', isOwn ? 'justify-end' : 'justify-start')}>
        <span>{new Date(message.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
        {isOwn && message.type !== 'call' && <Status message={message} />}
      </div>
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Options du message" className="p-1 text-muted-foreground">
        <MoreHorizontal className="w-4 h-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={isOwn ? 'end' : 'start'}>
        <DropdownMenuItem onClick={() => onDelete(message, false)}>Supprimer pour moi</DropdownMenuItem>
        {isOwn && !message.is_deleted && !message._state && message.type !== 'call' && (
          <DropdownMenuItem onClick={() => onDelete(message, true)} className="text-destructive">
            Supprimer pour tous
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
);
