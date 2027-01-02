import { Package } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { fcfa, orderNumber, statusLabels, type Order } from '@/lib/orders';

export const OrderList = ({ orders, seller = false }: { orders: Order[]; seller?: boolean }) => {
  const navigate = useNavigate();
  if (orders.length === 0) {
    return (
      <div className="flex flex-col items-center py-20 text-center">
        <Package className="w-12 h-12 text-muted-foreground mb-3" />
        <p className="text-muted-foreground">Aucune commande dans cette catégorie</p>
      </div>
    );
  }
  return (
    <div className="px-4 py-4 space-y-3">
      {orders.map(order => (
        <button key={order.id} onClick={() => navigate(`/orders/${order.id}`)}
          className="w-full flex gap-3 p-4 rounded-2xl bg-card/30 border border-border/20 text-left">
          {order.product_image
            ? <img loading="lazy" src={order.product_image} alt="" className="w-16 h-16 rounded-xl object-cover" />
            : <div className="w-16 h-16 rounded-xl bg-muted flex items-center justify-center"><Package className="w-6 h-6 text-muted-foreground" /></div>}
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-semibold text-foreground truncate">{order.product_name}</h3>
            <p className="text-xs text-muted-foreground">
              {orderNumber(order.id)} · Qté {order.quantity}{order.variant_label && ` · ${order.variant_label}`}
            </p>
            <div className="flex items-center justify-between mt-2">
              <p className="text-sm font-bold text-primary">{fcfa(seller ? order.seller_amount : order.total_price)}</p>
              <span className={cn('text-xs font-semibold', statusLabels[order.status]?.color)}>
                {statusLabels[order.status]?.label ?? order.status}
              </span>
            </div>
          </div>
        </button>
      ))}
    </div>
  );
};
