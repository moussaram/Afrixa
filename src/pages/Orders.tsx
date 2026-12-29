import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/useAuth';
import { listOrders, type Order } from '@/lib/orders';
import { OrderList } from '@/components/common/OrderList';
import { SkeletonList } from '@/components/common/SkeletonLoader';
import { ErrorWithRetry } from '@/components/common/ErrorWithRetry';

const tabs: { id: string; label: string; statuses?: string[] }[] = [
  { id: 'all', label: 'Toutes' },
  { id: 'active', label: 'En cours', statuses: ['en_attente', 'payee', 'en_preparation', 'expediee', 'litige'] },
  { id: 'delivered', label: 'Livrées', statuses: ['livree', 'terminee'] },
  { id: 'cancelled', label: 'Annulées', statuses: ['annulee'] },
];

const Orders = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('all');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setFailed(false);
    try {
      setOrders(await listOrders('buyer_id', user.id));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  const statuses = tabs.find(t => t.id === activeTab)?.statuses;

  return (
    <div className="min-h-screen bg-background pb-20">
      <header className="sticky top-0 z-40 glass border-b border-border/30">
        <div className="flex items-center gap-3 px-4 py-4">
          <button onClick={() => navigate(-1)} className="p-1"><ArrowLeft className="w-6 h-6 text-foreground" /></button>
          <h1 className="flex-1 text-lg font-bold text-foreground">📦 Mes commandes</h1>
        </div>
        <div className="flex px-2 pb-1">
          {tabs.map(tab => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)}
              className={cn('flex-1 py-2 text-sm font-medium', activeTab === tab.id ? 'text-primary border-b-2 border-primary' : 'text-muted-foreground')}>
              {tab.label}
            </button>
          ))}
        </div>
      </header>
      {loading ? <SkeletonList rows={4} />
        : failed ? <ErrorWithRetry onRetry={load} />
        : <OrderList orders={statuses ? orders.filter(o => statuses.includes(o.status)) : orders} />}
    </div>
  );
};

export default Orders;
