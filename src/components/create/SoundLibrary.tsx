import { Volume2, X } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { SoundBrowser } from '@/components/sounds/SoundBrowser';
import type { Sound } from '@/lib/sounds';

export type { Sound };

interface SoundLibraryProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSound: (sound: Sound | null) => void;
  selectedSound: Sound | null;
  volume: number;
  onVolumeChange: (volume: number) => void;
}

export const SoundLibrary = ({ isOpen, onClose, onSelectSound, selectedSound, volume, onVolumeChange }: SoundLibraryProps) => (
  <Sheet open={isOpen} onOpenChange={onClose}>
    <SheetContent side="bottom" className="h-[75vh] overflow-y-auto rounded-t-3xl">
      <SheetHeader className="pb-3">
        <SheetTitle className="text-lg font-semibold">Ajouter un son</SheetTitle>
      </SheetHeader>
      {selectedSound && (
        <div className="mb-3 p-3 bg-muted/50 rounded-xl space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-foreground truncate">{selectedSound.title}</p>
            <button onClick={() => onSelectSound(null)} aria-label="Retirer le son"><X className="w-4 h-4" /></button>
          </div>
          <div className="flex items-center gap-3">
            <Volume2 className="w-4 h-4 text-muted-foreground" />
            <Slider value={[volume]} onValueChange={v => onVolumeChange(v[0])} max={100} step={1} className="flex-1" />
            <span className="text-sm text-muted-foreground w-10">{volume}%</span>
          </div>
        </div>
      )}
      <SoundBrowser onSelect={onSelectSound} selectedId={selectedSound?.id} />
    </SheetContent>
  </Sheet>
);
