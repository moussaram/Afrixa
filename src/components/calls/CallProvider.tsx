/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/useAuth';
import { CallContext, type CallKind } from './callContext';
import { CallScreen } from './CallScreen';

const db = supabase as any;

interface CallRow {
  id: string;
  caller_id: string;
  callee_id: string;
  kind: CallKind;
  status: string;
  created_at: string;
}

const isLive = (call: CallRow) => call.status === 'ringing' || call.status === 'accepted';

/** Appels entrants et sortants, et accuses de reception, sur tous les ecrans. */
export const CallProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const [call, setCall] = useState<CallRow | null>(null);
  const [name, setName] = useState('');
  const callRef = useRef<CallRow | null>(null);
  callRef.current = call;

  const apply = useCallback((row: CallRow) => {
    const current = callRef.current;
    if (current?.id === row.id) {
      if (isLive(row)) { setCall(row); return; }
      if (row.status === 'declined') toast('Appel refusé');
      setCall(null);
      return;
    }
    // Seuls les appels entrants recents apparaissent spontanement.
    if (!current && row.status === 'ringing' && row.callee_id === user?.id
      && Date.now() - new Date(row.created_at).getTime() < 45_000) setCall(row);
  }, [user]);

  useEffect(() => {
    if (!user) { setCall(null); return; }
    const delivered = () => { void db.rpc('mark_delivered'); };
    delivered();
    void db.from('calls').select('*').eq('callee_id', user.id).eq('status', 'ringing')
      .order('created_at', { ascending: false }).limit(1)
      .then(({ data }: { data: CallRow[] | null }) => { if (data?.[0]) apply(data[0]); });
    const channel = supabase.channel(`inbox-${user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, payload => {
        if ((payload.new as { sender_id: string }).sender_id !== user.id) delivered();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calls' }, payload => apply(payload.new as CallRow))
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [user, apply]);

  const callId = call?.id;
  const status = call?.status;
  const outgoing = call?.caller_id === user?.id;
  const peerId = call ? (outgoing ? call.callee_id : call.caller_id) : null;

  useEffect(() => {
    if (!peerId) { setName(''); return; }
    void supabase.from('public_profiles').select('username, prenom').eq('user_id', peerId).maybeSingle()
      .then(({ data }) => setName(data?.username || data?.prenom || 'Utilisateur'));
  }, [peerId]);

  const hangUp = useCallback(async () => {
    const current = callRef.current;
    setCall(null);
    if (current) await db.rpc('end_call', { p_call_id: current.id });
  }, []);

  // Sonnerie sans reponse, signal de vie pendant l'appel, et rattrapage si le temps reel manque.
  useEffect(() => {
    if (!callId) return;
    const timeout = status === 'ringing'
      ? window.setTimeout(() => { if (outgoing) void hangUp(); else setCall(null); }, 45_000)
      : undefined;
    const poll = window.setInterval(async () => {
      if (status === 'accepted') await db.rpc('call_heartbeat', { p_call_id: callId });
      const { data } = await db.from('calls').select('*').eq('id', callId).maybeSingle();
      if (data) apply(data);
    }, 5000);
    if (status === 'ringing' && !outgoing) navigator.vibrate?.([500, 300, 500, 300, 500]);
    return () => { window.clearTimeout(timeout); window.clearInterval(poll); };
  }, [callId, status, outgoing, hangUp, apply]);

  const startCall = useCallback(async (conversationId: string, kind: CallKind) => {
    if (callRef.current) return;
    const { data: id, error } = await db.rpc('start_call', { p_conversation: conversationId, p_kind: kind });
    if (error) { toast.error(error.message); return; }
    const { data } = await db.from('calls').select('*').eq('id', id).single();
    if (data) setCall(data);
  }, []);

  const answer = async () => {
    if (!call) return;
    const { error } = await db.rpc('answer_call', { p_call_id: call.id, p_accept: true });
    if (error) { toast.error(error.message); setCall(null); return; }
    setCall({ ...call, status: 'accepted' });
  };

  return (
    <CallContext.Provider value={{ startCall }}>
      {children}
      {call && !outgoing && call.status === 'ringing' && (
        <div className="fixed inset-0 z-[100] bg-background flex flex-col items-center justify-center gap-3">
          <p className="text-2xl font-black text-foreground">{name}</p>
          <p className="text-muted-foreground">{call.kind === 'video' ? 'Appel vidéo' : 'Appel audio'} entrant</p>
          <div className="flex gap-16 mt-10">
            <button aria-label="Refuser" onClick={hangUp} className="w-16 h-16 rounded-full bg-destructive flex items-center justify-center">
              <PhoneOff className="w-7 h-7 text-destructive-foreground" />
            </button>
            <button aria-label="Répondre" onClick={answer} className="w-16 h-16 rounded-full bg-green-600 flex items-center justify-center">
              <Phone className="w-7 h-7 text-white" />
            </button>
          </div>
        </div>
      )}
      {call && (outgoing || call.status === 'accepted') && (
        <CallScreen key={call.id} callId={call.id} kind={call.kind} name={name}
          accepted={call.status === 'accepted'} onHangUp={hangUp} />
      )}
    </CallContext.Provider>
  );
};
