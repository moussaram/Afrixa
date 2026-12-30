import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Phone, Video, MoreVertical, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/useAuth';
import { useChatMessages, type MessageRow } from '@/hooks/useChatMessages';
import { MessageBubble } from '@/components/chat/MessageBubble';
import { ChatInput } from '@/components/chat/ChatInput';
import { BlockUserDialog } from '@/components/chat/BlockUserDialog';
import { ReportUserDialog } from '@/components/chat/ReportUserDialog';
import { useCalls } from '@/components/calls/callContext';
import { blockUser, unblockUser } from '@/lib/security';
import { useTypingIndicator } from '@/hooks/useTypingIndicator';
import { useUserPresence, usePresenceHeartbeat } from '@/hooks/usePresence';
import { ErrorWithRetry } from '@/components/common/ErrorWithRetry';
import { toast } from 'sonner';

interface OtherProfile {
  user_id: string;
  username: string | null;
  prenom: string | null;
  nom: string | null;
  avatar_url: string | null;
}

const formatLastSeen = (iso: string | null) => {
  if (!iso) return 'Hors ligne';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'À l\'instant';
  if (mins < 60) return `Vu il y a ${mins} min`;
  if (mins < 1440) return `Vu il y a ${Math.floor(mins / 60)}h`;
  return `Vu le ${new Date(iso).toLocaleDateString('fr-FR')}`;
};

const Chat = () => {
  const navigate = useNavigate();
  const { conversationId } = useParams<{ conversationId: string }>();
  const { user } = useAuth();
  usePresenceHeartbeat();

  const [other, setOther] = useState<OtherProfile | null>(null);
  const [convError, setConvError] = useState<string | null>(null);
  const [convLoading, setConvLoading] = useState(true);
  const [blocks, setBlocks] = useState({ i_blocked: false, blocked_me: false });
  const [blockOpen, setBlockOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const { startCall } = useCalls();

  const { messages, loading, error, sendText, sendMedia, deleteMessage, markAsRead, refetch } =
    useChatMessages(conversationId);
  const presence = useUserPresence(other?.user_id);
  const { otherIsTyping, onInputChange, setTyping } = useTypingIndicator(
    conversationId,
    other?.user_id
  );

  // Load conversation + other profile
  useEffect(() => {
    if (!conversationId || !user) return;
    let active = true;
    (async () => {
      setConvLoading(true);
      const { data: conv, error: e } = await supabase
        .from('conversations')
        .select('participant_1, participant_2')
        .eq('id', conversationId)
        .maybeSingle();
      if (!active) return;
      if (e || !conv) {
        setConvError(e?.message || 'Conversation introuvable');
        setConvLoading(false);
        return;
      }
      const otherId = conv.participant_1 === user.id ? conv.participant_2 : conv.participant_1;
      const { data: prof } = await supabase
        .from('public_profiles')
        .select('user_id, username, prenom, nom, avatar_url')
        .eq('user_id', otherId)
        .maybeSingle();
      if (!active) return;
      setOther(prof || { user_id: otherId, username: null, prenom: null, nom: null, avatar_url: null });
      setConvLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [conversationId, user]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, otherIsTyping]);

  // Lu seulement quand l'ecran est reellement visible.
  useEffect(() => {
    if (loading || messages.length === 0) return;
    const read = () => void markAsRead();
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [loading, messages.length, markAsRead]);

  const otherId = other?.user_id;
  const loadBlocks = useCallback(async () => {
    if (!otherId) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase as any).rpc('block_status', { p_other: otherId });
    if (data?.[0]) setBlocks(data[0]);
  }, [otherId]);
  useEffect(() => { void loadBlocks(); }, [loadBlocks]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (actionError) {
      toast.error(actionError instanceof Error ? actionError.message : 'Action impossible');
    }
  };

  const setBlocked = (blocked: boolean) => run(async () => {
    if (!user || !otherId) return;
    await (blocked ? blockUser : unblockUser)(user.id, otherId);
    await loadBlocks();
  });

  const remove = (message: MessageRow, forEveryone: boolean) => run(() => deleteMessage(message, forEveryone));
  const unavailable = blocks.i_blocked || blocks.blocked_me;

  const name = other?.username || other?.prenom || 'Utilisateur';

  if (convLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="animate-pulse text-muted-foreground">Chargement...</div>
      </div>
    );
  }

  if (convError || !other) {
    return (
      <div className="min-h-screen bg-background">
        <ErrorWithRetry message={convError || 'Conversation introuvable'} onRetry={() => navigate('/messages')} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-40 glass border-b border-border/30">
        <div className="flex items-center gap-3 px-2 py-2">
          <Button variant="ghost" size="icon" onClick={() => navigate('/messages')}>
            <ArrowLeft className="w-6 h-6" />
          </Button>

          <button
            className="flex items-center gap-3 flex-1 min-w-0"
            onClick={() => navigate(`/user/${other.user_id}`)}
          >
            <div className="relative">
              <Avatar className="w-10 h-10">
                <AvatarImage src={other.avatar_url || undefined} alt={name} loading="lazy" />
                <AvatarFallback>{name[0]?.toUpperCase() || '?'}</AvatarFallback>
              </Avatar>
              {presence?.is_online && (
                <span className="absolute bottom-0 right-0 w-3 h-3 bg-green-500 rounded-full border-2 border-background" />
              )}
            </div>
            <div className="text-left min-w-0">
              <p className="font-semibold text-foreground truncate">@{name}</p>
              <p className="text-xs text-muted-foreground">
                {otherIsTyping ? (
                  <span className="text-primary">En train d'écrire...</span>
                ) : presence?.is_online ? (
                  <span className="text-green-500">En ligne</span>
                ) : (
                  formatLastSeen(presence?.last_seen || null)
                )}
              </p>
            </div>
          </button>

          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" className="text-primary" aria-label="Appel vidéo"
              disabled={unavailable} onClick={() => conversationId && startCall(conversationId, 'video')}>
              <Video className="w-6 h-6" />
            </Button>
            <Button variant="ghost" size="icon" className="text-primary" aria-label="Appel audio"
              disabled={unavailable} onClick={() => conversationId && startCall(conversationId, 'audio')}>
              <Phone className="w-6 h-6" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Options">
                  <MoreVertical className="w-6 h-6" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => navigate(`/user/${other.user_id}`)}>
                  Voir le profil
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => (blocks.i_blocked ? setBlocked(false) : setBlockOpen(true))}>
                  {blocks.i_blocked ? 'Débloquer' : 'Bloquer'}
                </DropdownMenuItem>
                <DropdownMenuItem className="text-destructive" onClick={() => setReportOpen(true)}>
                  Signaler la conversation
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto py-4 space-y-1">
        {loading ? (
          <div className="flex justify-center py-8">
            <div className="animate-pulse text-muted-foreground text-sm">Chargement...</div>
          </div>
        ) : error ? (
          <ErrorWithRetry message={error} onRetry={refetch} />
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full px-4 pt-12">
            <Avatar className="w-20 h-20 mb-4">
              <AvatarImage src={other.avatar_url || undefined} alt={name} loading="lazy" />
              <AvatarFallback>{name[0]?.toUpperCase() || '?'}</AvatarFallback>
            </Avatar>
            <p className="font-semibold text-foreground">@{name}</p>
            <p className="text-sm text-muted-foreground text-center mt-1">
              Envoyez votre premier message
            </p>
          </div>
        ) : (
          messages.map(message => (
            <MessageBubble key={message.client_id ?? message.id} message={message}
              isOwn={message.sender_id === user?.id} onDelete={remove} />
          ))
        )}

        {otherIsTyping && (
          <div className="flex gap-2 px-4">
            <div className="w-8" />
            <div className="bg-muted rounded-2xl px-4 py-3 rounded-bl-sm">
              <div className="flex gap-1">
                <span className="w-2 h-2 rounded-full bg-muted-foreground/60 animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-2 h-2 rounded-full bg-muted-foreground/60 animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-2 h-2 rounded-full bg-muted-foreground/60 animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {messages.length > 8 && (
        <Button
          variant="secondary"
          size="icon"
          className="absolute bottom-24 right-4 rounded-full shadow-lg"
          onClick={() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
        >
          <ChevronDown className="w-5 h-5" />
        </Button>
      )}

      {unavailable ? (
        <div className="border-t border-border p-4 text-center text-sm text-muted-foreground">
          {blocks.i_blocked
            ? <button onClick={() => setBlocked(false)} className="text-primary font-semibold">Débloquer pour écrire</button>
            : 'Tu ne peux plus contacter cette personne.'}
        </div>
      ) : (
        <ChatInput
          onSendText={text => { setTyping(false); void run(() => sendText(text)); }}
          onSendMedia={(type, file, duration) => void run(() => sendMedia(type, file, duration))}
          onTyping={onInputChange}
        />
      )}

      <BlockUserDialog open={blockOpen} onOpenChange={setBlockOpen} name={name} onConfirm={() => setBlocked(true)} />
      <ReportUserDialog open={reportOpen} onOpenChange={setReportOpen} name={name}
        conversationId={conversationId!} onBlock={() => setBlocked(true)} />
    </div>
  );
};

export default Chat;
