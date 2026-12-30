/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/integrations/supabase/client';
import { cn } from '@/lib/utils';

interface ReportUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  conversationId: string;
  onBlock: () => void;
}

const reasons = ['Harcèlement', 'Spam', 'Arnaque ou fraude', 'Contenu inapproprié', 'Discours haineux', 'Violence', 'Usurpation d’identité', 'Autre'];

export const ReportUserDialog = ({ open, onOpenChange, name, conversationId, onBlock }: ReportUserDialogProps) => {
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    const { error } = await (supabase as any).rpc('report_conversation', {
      p_conversation: conversationId, p_reason: reason, p_description: details || null,
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success('Signalement envoyé à la modération');
    if (block) onBlock();
    setReason('');
    setDetails('');
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Signaler la conversation</DialogTitle>
          <DialogDescription>Les 50 derniers messages seront transmis à la modération.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {reasons.map(item => (
            <button key={item} onClick={() => setReason(item)}
              className={cn('px-3 py-2 rounded-full text-sm', reason === item ? 'gradient-primary text-primary-foreground' : 'bg-muted')}>
              {item}
            </button>
          ))}
        </div>
        <Textarea value={details} onChange={e => setDetails(e.target.value)} maxLength={500} placeholder="Détails (facultatif)" />
        <label className="flex gap-2 text-sm">
          <input type="checkbox" checked={block} onChange={e => setBlock(e.target.checked)} /> Bloquer aussi @{name}
        </label>
        <Button disabled={!reason || busy} onClick={submit} className="bg-destructive text-destructive-foreground">
          {busy ? 'Envoi…' : 'Signaler'}
        </Button>
      </DialogContent>
    </Dialog>
  );
};
