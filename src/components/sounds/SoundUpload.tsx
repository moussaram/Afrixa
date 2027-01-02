import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/useAuth';
import { uploadSound } from '@/lib/sounds';

const input = 'w-full px-3 py-2 rounded-lg bg-background border border-border/30 text-sm text-foreground';

export const SoundUpload = ({ onDone }: { onDone: () => void }) => {
  const { user } = useAuth();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [category, setCategory] = useState('Afrobeats');
  const [license, setLicense] = useState<'own_creation' | 'royalty_free'>('own_creation');
  const [proof, setProof] = useState('');
  const [allowReuse, setAllowReuse] = useState(true);
  const [certified, setCertified] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!user || !file || !title.trim()) { toast.error('Fichier et titre requis'); return; }
    if (!certified) { toast.error('Certifie que tu as les droits'); return; }
    setBusy(true);
    try {
      await uploadSound({ file, title, artist, category, license, proof, allowReuse, userId: user.id });
      toast.success('Son envoyé. Il sera disponible après analyse.');
      onDone();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Envoi impossible');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 p-3 rounded-xl border border-border/30">
      <input type="file" accept="audio/*" onChange={e => setFile(e.target.files?.[0] ?? null)} className="text-xs" />
      <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Titre" maxLength={80} className={input} />
      <input value={artist} onChange={e => setArtist(e.target.value)} placeholder="Artiste" maxLength={80} className={input} />
      <select value={category} onChange={e => setCategory(e.target.value)} className={input}>
        {['Afrobeats', 'Amapiano', 'Coupé-décalé', 'Zouglou', 'Gospel', 'Rap', 'Traditionnel', 'Effet', 'Autre'].map(c => <option key={c}>{c}</option>)}
      </select>
      <select value={license} onChange={e => setLicense(e.target.value as typeof license)} className={input}>
        <option value="own_creation">C’est ma propre création</option>
        <option value="royalty_free">Son libre de droits</option>
      </select>
      {license === 'royalty_free' && (
        <input value={proof} onChange={e => setProof(e.target.value)} placeholder="Source et licence (lien)" className={input} />
      )}
      <label className="flex gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={allowReuse} onChange={e => setAllowReuse(e.target.checked)} />
        Les autres peuvent l’utiliser dans leurs vidéos
      </label>
      <label className="flex gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={certified} onChange={e => setCertified(e.target.checked)} />
        Je certifie avoir les droits sur ce son et j’accepte qu’il soit retiré sinon.
      </label>
      <button disabled={busy} onClick={submit} className="w-full py-2.5 rounded-lg gradient-primary text-primary-foreground text-sm font-semibold disabled:opacity-50">
        {busy ? 'Envoi…' : 'Envoyer le son'}
      </button>
    </div>
  );
};
