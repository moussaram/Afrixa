import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { db, fcfa, orderNumber, releaseEscrow, statusLabels, type Order } from '@/lib/orders';

interface Dispute { order_id: string; reason: string; buyer_evidence: string | null; seller_evidence: string | null }

const button = 'flex-1 py-2 rounded-lg text-xs font-semibold disabled:opacity-50';

export const OrderArbitration = () => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [disputes, setDisputes] = useState<Record<string, Dispute>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data } = await db.rpc('list_orders_to_arbitrate');
    setOrders(data ?? []);
    const ids = (data ?? []).map((o: Order) => o.id);
    if (!ids.length) return;
    const { data: rows } = await db.rpc('list_disputes', { p_order_ids: ids });
    setDisputes(Object.fromEntries((rows ?? []).map((d: Dispute) => [d.order_id, d])));
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await task();
      toast.success('Fait');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Action impossible');
    } finally {
      await load();
      setBusy(false);
    }
  };

  const rpc = async (name: string, params: Record<string, string>) => {
    const { error } = await db.rpc(name, params);
    if (error) throw new Error(error.message);
  };

  if (!orders.length) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-bold text-foreground">Litiges et remboursements ({orders.length})</h2>
      {orders.map(order => {
        const dispute = disputes[order.id];
        const note = notes[order.id] ?? '';
        return (
          <div key={order.id} className="p-4 rounded-2xl bg-card/30 border border-border/20 space-y-2">
            <p className="text-sm font-semibold text-foreground">{orderNumber(order.id)} · {order.product_name}</p>
            <p className="text-xs text-muted-foreground">{fcfa(order.total_price)} · {statusLabels[order.status]?.label}</p>
            {dispute && <>
              <p className="text-xs text-foreground">Motif : {dispute.reason}</p>
              {dispute.buyer_evidence && <p className="text-xs text-muted-foreground">Acheteur : {dispute.buyer_evidence}</p>}
              {dispute.seller_evidence && <p className="text-xs text-muted-foreground">Vendeur : {dispute.seller_evidence}</p>}
            </>}
            {(order.status === 'litige' || order.refund_status === 'a_rembourser') && (
              <input value={note} onChange={e => setNotes(prev => ({ ...prev, [order.id]: e.target.value }))}
                placeholder={order.status === 'litige' ? 'Justification de la décision' : 'Référence du remboursement FedaPay'}
                className="w-full px-3 py-2 rounded-lg bg-background border border-border/20 text-xs text-foreground" />
            )}
            <div className="flex gap-2">
              {order.status === 'litige' && <>
                <button disabled={busy} className={`${button} bg-red-500/10 text-red-400`}
                  onClick={() => run(() => rpc('resolve_dispute', { p_order_id: order.id, p_outcome: 'rembourser', p_decision: note }))}>
                  Rembourser l'acheteur
                </button>
                <button disabled={busy} className={`${button} bg-emerald-500/10 text-emerald-400`}
                  onClick={() => run(async () => {
                    await rpc('resolve_dispute', { p_order_id: order.id, p_outcome: 'payer_vendeur', p_decision: note });
                    await releaseEscrow(order.id);
                  })}>
                  Payer le vendeur
                </button>
              </>}
              {order.refund_status === 'a_rembourser' && (
                <button disabled={busy} className={`${button} bg-primary/10 text-primary`}
                  onClick={() => run(() => rpc('mark_order_refunded', { p_order_id: order.id, p_reference: note }))}>
                  Marquer comme remboursé
                </button>
              )}
              {order.status === 'livree' && (
                <button disabled={busy} className={`${button} bg-emerald-500/10 text-emerald-400`}
                  onClick={() => run(() => releaseEscrow(order.id))}>
                  Relancer le versement
                </button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
};
