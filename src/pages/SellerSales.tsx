import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/useAuth';
import { fcfa, listOrders, type Order } from '@/lib/orders';
import { OrderList } from '@/components/common/OrderList';
import { SkeletonList } from '@/components/common/SkeletonLoader';
import { ErrorWithRetry } from '@/components/common/ErrorWithRetry';

const tabs = [
  { id: 'payee', label: 'Nouvelles', statuses: ['payee'] },
  { id: 'en_preparation', label: 'Préparation', statuses: ['en_preparation'] },
  { id: 'expediee', label: 'Expédiées', statuses: ['expediee'] },
  { id: 'done', label: 'Terminées', statuses: ['livree', 'terminee'] },
  { id: 'litige', label: 'Litiges', statuses: ['litige'] },
  { id: 'other', label: 'Autres', statuses: ['en_attente', 'annulee'] },
];

const SellerSales = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('payee');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setFailed(false);
    try {
      setOrders(await listOrders('seller_id', user.id));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  const count = (statuses: string[]) => orders.filter(o => statuses.includes(o.status)).length;
  const earned = orders.filter(o => ['livree', 'terminee'].includes(o.status)).reduce((sum, o) => sum + o.seller_amount, 0);
  const stats = [
    { label: 'À préparer', value: String(count(['payee'])) },
    { label: 'Expédiées', value: String(count(['expediee'])) },
    { label: 'Ventes livrées', value: fcfa(earned) },
  ];
  const statuses = tabs.find(t => t.id === activeTab)!.statuses;

  return (
    <div className="min-h-screen bg-background pb-20">
      <header className="sticky top-0 z-40 glass border-b border-border/30">
        <div className="flex items-center gap-3 px-4 py-4">
          <button onClick={() => navigate(-1)} className="p-1"><ArrowLeft className="w-6 h-6 text-foreground" /></button>
          <h1 className="flex-1 text-lg font-bold text-foreground">🛍️ Mes ventes</h1>
        </div>
      </header>
      <div className="grid grid-cols-3 gap-2 px-4 py-4">
        {stats.map(s => (
          <div key={s.label} className="p-3 rounded-xl bg-card/30 border border-border/20 text-center">
            <p className="text-sm font-bold text-foreground">{s.value}</p>
            <p className="text-[10px] text-muted-foreground">{s.label}</p>
          </div>
        ))}
      </div>
      <div className="flex overflow-x-auto hide-scrollbar px-2 border-b border-border/20">
        {tabs.map(tab => (
          <button key={tab.id} onClick={() => setActiveTab(tab.id)}
            className={cn('flex-shrink-0 px-3 py-2.5 text-xs font-medium', activeTab === tab.id ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground')}>
            {tab.label} ({count(tab.statuses)})
          </button>
        ))}
      </div>
      {loading ? <SkeletonList rows={4} />
        : failed ? <ErrorWithRetry onRetry={load} />
        : <OrderList orders={orders.filter(o => statuses.includes(o.status))} seller />}
    </div>
  );
};

export default SellerSales;
