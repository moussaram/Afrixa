import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { db, fcfa, orderNumber } from '@/lib/orders';

interface Blocked {
  payout_id: string; order_id: string | null; product_name: string | null; amount: number;
  status: string; needs_review: boolean; fedapay_transfer_id: string | null;
}

export const BlockedPayouts = () => {
  const [rows, setRows] = useState<Blocked[]>([]);

  const load = useCallback(async () => {
    const { data } = await db.rpc('list_blocked_payouts');
    setRows(data ?? []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const retry = async (id: string) => {
    if (!window.confirm('Avez-vous vérifié chez FedaPay que cet argent n’est PAS parti ?')) return;
    const { error } = await db.rpc('moderator_retry_order_payout', { p_payout_id: id });
    if (error) toast.error(error.message);
    else toast.success('Versement relancé au prochain passage');
    await load();
  };

  if (!rows.length) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-bold text-foreground">Versements bloqués ({rows.length})</h2>
      {rows.map(row => (
        <div key={row.payout_id} className="p-4 rounded-2xl bg-card/30 border border-border/20 space-y-2">
          <p className="text-sm font-semibold text-foreground">
            {row.order_id ? `${orderNumber(row.order_id)} · ${row.product_name}` : 'Retrait créateur'} · {fcfa(row.amount)}
          </p>
          <p className="text-xs text-muted-foreground">
            {row.needs_review ? 'Conflit avec FedaPay : à vérifier' : row.status === 'echec' ? 'Échec' : 'Sans réponse'}
            {row.fedapay_transfer_id && ` · FedaPay ${row.fedapay_transfer_id}`}
          </p>
          {row.order_id && !row.needs_review && (
            <button onClick={() => void retry(row.payout_id)} className="w-full py-2 rounded-lg text-xs font-semibold bg-primary/10 text-primary">
              Relancer le versement
            </button>
          )}
        </div>
      ))}
    </section>
  );
};
