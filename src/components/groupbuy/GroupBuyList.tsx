import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { listCampaigns, type Campaign } from '@/lib/groupBuy';
import { useAuth } from '@/contexts/useAuth';
import { GroupBuyCard } from './GroupBuyCard';

export const GroupBuyList = () => {
  const { user } = useAuth();
  const [mine, setMine] = useState(false);
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setFailed(false);
      setCampaigns(await listCampaigns(mine));
    } catch {
      setFailed(true);
    }
  }, [mine]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div className="px-4 py-4 space-y-3">
      {user && (
        <div className="flex gap-2">
          {[false, true].map((value) => (
            <button key={String(value)} onClick={() => { setCampaigns(null); setMine(value); }}
              className={cn('flex-1 py-2 rounded-xl text-sm font-semibold', mine === value ? 'gradient-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
              {value ? 'Mes campagnes' : 'En cours'}
            </button>
          ))}
        </div>
      )}
      {failed && <button onClick={() => void load()} className="w-full text-sm text-destructive">Erreur de chargement. Réessayer</button>}
      {!campaigns && !failed && <p className="text-center text-sm text-muted-foreground py-8">Chargement…</p>}
      {campaigns?.length === 0 && <p className="text-center text-sm text-muted-foreground py-8">Aucune campagne pour le moment</p>}
      {campaigns?.map((c) => <GroupBuyCard key={c.id} campaign={c} onChange={() => void load()} />)}
    </div>
  );
};
