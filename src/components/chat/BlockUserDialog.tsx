import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface BlockUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  onConfirm: () => void;
}

export const BlockUserDialog = ({ open, onOpenChange, name, onConfirm }: BlockUserDialogProps) => (
  <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogContent className="max-w-sm">
      <AlertDialogHeader>
        <AlertDialogTitle>Bloquer @{name} ?</AlertDialogTitle>
        <AlertDialogDescription>
          Vous ne pourrez plus vous écrire ni vous appeler, et votre statut en ligne sera masqué.
          Tu pourras débloquer cette personne depuis cette conversation.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter className="flex-row gap-2">
        <AlertDialogCancel className="flex-1 m-0">Annuler</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm} className="flex-1 bg-destructive text-destructive-foreground">
          Bloquer
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
