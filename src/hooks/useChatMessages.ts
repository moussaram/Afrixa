/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/useAuth';

const db = supabase as any;
export const CHAT_BUCKET = 'chat-media';
export type MediaType = 'image' | 'video' | 'audio';

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string | null;
  type: string;
  media_url: string | null;
  duration: number | null;
  client_id: string | null;
  is_deleted: boolean;
  delivered_at: string | null;
  read_at: string | null;
  created_at: string;
  /** local uniquement : en cours d'envoi ou en echec */
  _state?: 'sending' | 'failed';
}

export const useChatMessages = (conversationId: string | undefined) => {
  const { user } = useAuth();
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const upsert = useCallback((row: MessageRow) => setMessages(previous => {
    const index = previous.findIndex(m => m.id === row.id || (!!row.client_id && m.client_id === row.client_id));
    if (index < 0) return [...previous, row];
    const next = [...previous];
    next[index] = row;
    return next;
  }), []);

  const load = useCallback(async () => {
    if (!conversationId) return;
    const { data, error: loadError } = await db.from('messages').select('*')
      .eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(200);
    if (loadError) setError(loadError.message);
    else {
      setError(null);
      setMessages(previous => [...(data ?? []).reverse(), ...previous.filter(m => m._state)]);
    }
    setLoading(false);
  }, [conversationId]);

  useEffect(() => {
    setMessages([]);
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    if (!conversationId) return;
    const filter = `conversation_id=eq.${conversationId}`;
    const channel = supabase.channel(`messages-${conversationId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter },
        payload => upsert(payload.new as MessageRow))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter },
        payload => upsert(payload.new as MessageRow))
      // Au (re)branchement, rattraper ce qui a ete manque.
      .subscribe(status => { if (status === 'SUBSCRIBED') void load(); });
    return () => { void supabase.removeChannel(channel); };
  }, [conversationId, load, upsert]);

  const markAsRead = useCallback(async () => {
    if (conversationId && document.visibilityState === 'visible') {
      await db.rpc('mark_read', { p_conversation: conversationId });
    }
  }, [conversationId]);

  const send = useCallback(async (type: string, content: string | null, file?: Blob, duration?: number) => {
    if (!user || !conversationId) return;
    const clientId = crypto.randomUUID();
    const optimistic: MessageRow = {
      id: clientId, client_id: clientId, conversation_id: conversationId, sender_id: user.id,
      content, type, media_url: null, duration: duration ?? null, is_deleted: false,
      delivered_at: null, read_at: null, created_at: new Date().toISOString(), _state: 'sending',
    };
    upsert(optimistic);
    try {
      let path: string | null = null;
      if (file) {
        const mime = file.type.split(';')[0];
        const extension = (mime.split('/')[1] || 'bin').replace('quicktime', 'mov').replace(/[^a-z0-9]/g, '');
        path = `${conversationId}/${user.id}/${clientId}.${extension}`;
        const { error: uploadError } = await supabase.storage.from(CHAT_BUCKET).upload(path, file, { contentType: mime });
        if (uploadError) throw new Error('Envoi du fichier impossible (25 Mo maximum, image, vidéo ou audio)');
      }
      const { data, error: insertError } = await db.from('messages').insert({
        conversation_id: conversationId, sender_id: user.id, type, content,
        media_url: path, duration: duration ?? null, client_id: clientId,
      }).select().single();
      if (insertError) {
        if (path) void supabase.storage.from(CHAT_BUCKET).remove([path]);
        throw new Error(insertError.message);
      }
      upsert(data);
    } catch (sendError) {
      upsert({ ...optimistic, _state: 'failed' });
      throw sendError;
    }
  }, [user, conversationId, upsert]);

  const sendText = useCallback((text: string) => send('text', text), [send]);

  const sendMedia = useCallback((type: MediaType, file: Blob, duration?: number) => {
    if (file.size > 25 * 1024 * 1024) return Promise.reject(new Error('25 Mo maximum'));
    return send(type, null, file, duration);
  }, [send]);

  const deleteMessage = useCallback(async (message: MessageRow, forEveryone: boolean) => {
    if (!message._state) {
      const { data, error: deleteError } = await db.rpc('delete_message', {
        p_message_id: message.id, p_for_everyone: forEveryone,
      });
      if (deleteError) throw new Error(deleteError.message);
      if (data) void supabase.storage.from(CHAT_BUCKET).remove([data]);
      if (forEveryone) {
        upsert({ ...message, is_deleted: true, content: null, media_url: null });
        return;
      }
    }
    setMessages(previous => previous.filter(m => m.id !== message.id));
  }, [upsert]);

  return { messages, loading, error, sendText, sendMedia, deleteMessage, markAsRead, refetch: load };
};
