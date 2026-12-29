import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Star } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/useAuth';
import { createFedaPayCheckout } from '@/lib/fedapay';
import { db, fcfa, orderAction, orderNumber, releaseEscrow, statusLabels, type Order } from '@/lib/orders';

interface Entry { id: string; message: string | null; status: string; created_at: string }
interface Dispute { id: string; reason: string; status: string; buyer_evidence: string | null; seller_evidence: string | null; admin_decision: string | null }
type Form = 'ship' | 'cancel' | 'dispute' | 'evidence' | null;

const formTexts = {
  ship: { title: 'Infos de livraison (livreur, téléphone, n° de suivi)', button: 'Marquer comme expédiée' },
  cancel: { title: "Motif de l'annulation (obligatoire)", button: "Confirmer l'annulation" },
  dispute: { title: 'Explique le problème', button: 'Ouvrir le litige' },
  evidence: { title: 'Ta version et tes preuves', button: 'Envoyer' },
};

const card = 'p-4 rounded-2xl bg-card/30 border border-border/20 space-y-2';
const primary = 'w-full py-3 rounded-xl gradient-primary text-primary-foreground font-semibold text-sm disabled:opacity-50';
const danger = 'w-full py-3 rounded-xl bg-red-500/10 text-red-400 border border-red-500/20 font-semibold text-sm disabled:opacity-50';

const OrderDetail = () => {
  const navigate = useNavigate();
  const { orderId } = useParams();
  const { user } = useAuth();
  const [order, setOrder] = useState<Order | null>(null);
  const [timeline, setTimeline] = useState<Entry[]>([]);
  const [dispute, setDispute] = useState<Dispute | null>(null);
  const [other, setOther] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [form, setForm] = useState<Form>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!user || !orderId) { setLoading(false); return; }
    const { data } = await db.from('orders').select('*').eq('id', orderId).maybeSingle();
    setOrder(data);
    if (data) {
      const otherId = data.buyer_id === user.id ? data.seller_id : data.buyer_id;
      const [entries, disputes, profile, review] = await Promise.all([
        db.from('order_timeline').select('*').eq('order_id', orderId).order('created_at'),
        db.from('disputes').select('*').eq('order_id', orderId).order('created_at', { ascending: false }).limit(1),
        db.from('public_profiles').select('username').eq('user_id', otherId).maybeSingle(),
        db.from('reviews').select('id').eq('order_id', orderId).limit(1),
      ]);
      setTimeline(entries.data ?? []);
      setDispute(disputes.data?.[0] ?? null);
      setOther(profile.data?.username ?? 'utilisateur');
      setReviewed(Boolean(review.data?.length));
    }
    setLoading(false);
  }, [user, orderId]);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <p className="p-6 text-sm text-muted-foreground">Chargement…</p>;
  if (!order || !user) return <p className="p-6 text-sm text-muted-foreground">Commande introuvable.</p>;

  const isBuyer = order.buyer_id === user.id;
  const status = statusLabels[order.status];

  const run = async (task: () => Promise<void>, success: string) => {
    setBusy(true);
    try {
      await task();
      toast.success(success);
      setForm(null);
      setText('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action impossible');
    } finally {
      await load();
      setBusy(false);
    }
  };

  const release = async () => {
    try {
      await releaseEscrow(order.id);
    } catch {
      toast.error('Réception enregistrée, mais le versement au vendeur a échoué. Contacte le support.');
    }
  };

  const submitForm = () => {
    if (form === 'ship') return run(() => orderAction(order.id, 'ship', text), 'Commande expédiée');
    if (form === 'cancel') return run(() => orderAction(order.id, 'cancel', text), 'Commande annulée');
    if (form === 'dispute') return run(() => orderAction(order.id, 'dispute', text), 'Litige ouvert');
    if (form === 'evidence' && dispute) {
      return run(async () => {
        const { error } = await db.from('disputes')
          .update(isBuyer ? { buyer_evidence: text } : { seller_evidence: text }).eq('id', dispute.id);
        if (error) throw new Error(error.message);
      }, 'Ajouté au litige');
    }
  };

  const pay = () => run(async () => {
    const checkout = await createFedaPayCheckout(order.id);
    window.location.assign(checkout.checkoutUrl);
  }, 'Redirection vers FedaPay…');

  const sendReview = () => run(async () => {
    if (!rating) throw new Error('Choisis une note');
    const { error } = await db.from('reviews').insert({
      order_id: order.id, buyer_id: order.buyer_id, seller_id: order.seller_id, rating, comment: comment.trim() || null,
    });
    if (error) throw new Error(error.message);
  }, 'Merci pour ton avis');

  const canCancel = isBuyer
    ? ['en_attente', 'payee'].includes(order.status)
    : ['en_attente', 'payee', 'en_preparation'].includes(order.status);

  return (
    <div className="min-h-screen bg-background pb-24">
      <header className="sticky top-0 z-40 glass border-b border-border/30">
        <div className="flex items-center gap-3 px-4 py-4">
          <button onClick={() => navigate(-1)} className="p-1"><ArrowLeft className="w-6 h-6 text-foreground" /></button>
          <div>
            <h1 className="text-sm font-bold text-foreground">{orderNumber(order.id)}</h1>
            <p className={cn('text-xs font-semibold', status?.color)}>{status?.label ?? order.status}</p>
          </div>
        </div>
      </header>

      <div className="px-4 py-4 space-y-4">
        <div className={card}>
          <p className="text-sm font-semibold text-foreground">{order.product_name}</p>
          <p className="text-xs text-muted-foreground">
            Qté {order.quantity}{order.variant_label && ` · ${order.variant_label}`} · {isBuyer ? 'Vendeur' : 'Acheteur'} : @{other}
          </p>
          <p className="text-sm font-bold text-primary">{fcfa(order.total_price)}</p>
          {!isBuyer && <p className="text-xs text-muted-foreground">Tu recevras {fcfa(order.seller_amount)}</p>}
        </div>

        <div className={card}>
          <h3 className="text-sm font-semibold text-foreground">Livraison</h3>
          <p className="text-xs text-muted-foreground">{order.delivery_address || 'Adresse non renseignée'}</p>
          {!isBuyer && order.buyer_phone && <p className="text-xs text-muted-foreground">Téléphone : {order.buyer_phone}</p>}
          {order.buyer_note && <p className="text-xs text-muted-foreground">Note : {order.buyer_note}</p>}
          {order.delivery_note && <p className="text-xs text-foreground">Suivi : {order.delivery_note}</p>}
        </div>

        <div className={card}>
          <h3 className="text-sm font-semibold text-foreground">Historique</h3>
          {timeline.map(entry => (
            <div key={entry.id}>
              <p className="text-xs text-foreground">{entry.message ?? entry.status}</p>
              <p className="text-[10px] text-muted-foreground">{new Date(entry.created_at).toLocaleString('fr-FR')}</p>
            </div>
          ))}
        </div>

        {order.status === 'expediee' && order.auto_confirm_date && (
          <p className="text-xs text-amber-400">
            {isBuyer ? 'Sans réponse de ta part, la réception sera confirmée' : 'Confirmation automatique'} le {new Date(order.auto_confirm_date).toLocaleString('fr-FR')}.
          </p>
        )}

        {order.refund_status && (
          <p className="text-xs text-amber-400">
            {order.refund_status === 'rembourse' ? 'Acheteur remboursé.' : "Remboursement de l'acheteur en attente."}
          </p>
        )}

        {dispute && (
          <div className={card}>
            <h3 className="text-sm font-semibold text-foreground">Litige {dispute.status === 'resolu' ? 'résolu' : 'en cours'}</h3>
            <p className="text-xs text-muted-foreground">Motif : {dispute.reason}</p>
            {dispute.buyer_evidence && <p className="text-xs text-muted-foreground">Acheteur : {dispute.buyer_evidence}</p>}
            {dispute.seller_evidence && <p className="text-xs text-muted-foreground">Vendeur : {dispute.seller_evidence}</p>}
            {dispute.admin_decision && <p className="text-xs text-foreground">Décision : {dispute.admin_decision}</p>}
            {dispute.status === 'ouvert' && <button onClick={() => setForm('evidence')} className="text-xs font-semibold text-primary">Ajouter ma version</button>}
          </div>
        )}

        {isBuyer && order.status === 'en_attente' && <button disabled={busy} onClick={pay} className={primary}>Payer maintenant</button>}
        {!isBuyer && order.status === 'payee' && (
          <button disabled={busy} onClick={() => run(() => orderAction(order.id, 'prepare'), 'Commande en préparation')} className={primary}>Préparer la commande</button>
        )}
        {!isBuyer && order.status === 'en_preparation' && <button onClick={() => setForm('ship')} className={primary}>Expédier</button>}
        {isBuyer && order.status === 'expediee' && (
          <button disabled={busy} className={primary} onClick={() => {
            if (!confirm('Confirmer la réception ? Le vendeur sera payé.')) return;
            void run(async () => { await orderAction(order.id, 'receive'); await release(); }, 'Réception confirmée');
          }}>J'ai reçu ma commande</button>
        )}
        {isBuyer && ['payee', 'en_preparation', 'expediee'].includes(order.status) && (
          <button onClick={() => setForm('dispute')} className={danger}>Signaler un problème</button>
        )}
        {canCancel && <button onClick={() => setForm('cancel')} className={danger}>Annuler la commande</button>}

        {isBuyer && ['livree', 'terminee'].includes(order.status) && !reviewed && (
          <div className={card}>
            <h3 className="text-sm font-semibold text-foreground">Ton avis</h3>
            <div className="flex gap-2">
              {[1, 2, 3, 4, 5].map(n => (
                <button key={n} onClick={() => setRating(n)} aria-label={`${n} étoiles`}>
                  <Star className={cn('w-7 h-7', n <= rating ? 'text-amber-400 fill-amber-400' : 'text-muted')} />
                </button>
              ))}
            </div>
            <textarea value={comment} onChange={e => setComment(e.target.value)} placeholder="Commentaire"
              className="w-full p-3 rounded-xl bg-background border border-border/20 text-sm text-foreground" />
            <button disabled={busy} onClick={sendReview} className={primary}>Publier l'avis</button>
          </div>
        )}

        {form && (
          <div className={card}>
            <p className="text-sm font-semibold text-foreground">{formTexts[form].title}</p>
            <textarea value={text} onChange={e => setText(e.target.value)} maxLength={500}
              className="w-full min-h-[80px] p-3 rounded-xl bg-background border border-border/20 text-sm text-foreground" />
            <button disabled={busy} onClick={submitForm} className={primary}>{formTexts[form].button}</button>
            <button onClick={() => { setForm(null); setText(''); }} className="w-full text-xs text-muted-foreground">Fermer</button>
          </div>
        )}
      </div>
    </div>
  );
};

export default OrderDetail;
