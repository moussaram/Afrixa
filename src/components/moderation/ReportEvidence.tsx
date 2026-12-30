/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { CHAT_BUCKET } from '@/hooks/useChatMessages';

interface Evidence {
  sender_id: string;
  type: string;
  content: string | null;
  media_url: string | null;
  url?: string;
}

/** Messages copies au moment du signalement d'une conversation. */
export const ReportEvidence = ({ reportId, targetId }: { reportId: string; targetId?: string | null }) => {
  const [messages, setMessages] = useState<Evidence[] | null>(null);

  const open = async () => {
    const { data, error } = await (supabase as any).from('conversation_report_evidence')
      .select('messages').eq('report_id', reportId).maybeSingle();
    if (error || !data) { toast.error('Messages indisponibles'); return; }
    setMessages(await Promise.all((data.messages as Evidence[]).map(async message => {
      if (!message.media_url || message.media_url.startsWith('http')) return { ...message, url: message.media_url ?? undefined };
      const signed = await supabase.storage.from(CHAT_BUCKET).createSignedUrl(message.media_url, 600);
      return { ...message, url: signed.data?.signedUrl };
    })));
  };

  if (!messages) {
    return <button onClick={open} className="mt-2 text-xs font-semibold text-primary">Voir les messages signalés</button>;
  }
  return (
    <div className="mt-2 max-h-64 overflow-y-auto space-y-1 rounded-xl bg-muted/40 p-2">
      {messages.map((message, index) => (
        <p key={index} className="text-xs break-words">
          <span className="font-bold">{message.sender_id === targetId ? 'Signalé' : 'Plaignant'} : </span>
          {message.content}
          {message.url && <a href={message.url} target="_blank" rel="noreferrer" className="text-primary underline"> fichier ({message.type})</a>}
        </p>
      ))}
    </div>
  );
};
