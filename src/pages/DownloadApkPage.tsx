import { Download, ShieldCheck, Smartphone } from "lucide-react";
import { Link } from "react-router-dom";

const APK_URL = "https://github.com/moussaram/Afrixa/releases/latest/download/Afrixa.apk";
const RELEASE_URL = "https://github.com/moussaram/Afrixa/releases/latest";

export default function DownloadApkPage() {
  return (
    <main className="min-h-screen bg-background px-5 py-10 text-foreground">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-8">
        <Link to="/" className="text-sm text-primary hover:underline">← Retour sur Afrixa</Link>
        <header className="flex items-center gap-4">
          <img src="/afrixa-icon.png" alt="Afrixa" className="h-16 w-16 rounded-2xl object-cover" />
          <div>
            <p className="text-sm text-muted-foreground">Application Android officielle</p>
            <h1 className="text-3xl font-bold">Télécharger Afrixa</h1>
          </div>
        </header>

        <section className="rounded-3xl border border-border bg-card p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-3">
            <Smartphone className="h-7 w-7 text-primary" />
            <div>
              <h2 className="text-xl font-semibold">Afrixa pour Android</h2>
              <p className="text-sm text-muted-foreground">Fichier d'installation APK</p>
            </div>
          </div>
          <a href={APK_URL} className="flex w-full items-center justify-center gap-3 rounded-xl bg-primary px-5 py-4 font-semibold text-primary-foreground shadow hover:opacity-90">
            <Download className="h-5 w-5" />
            Télécharger le fichier APK
          </a>
          <p className="mt-3 text-center text-xs text-muted-foreground">Le téléchargement provient des Releases officielles GitHub d'Afrixa.</p>
          <a href={RELEASE_URL} className="mt-4 block text-center text-sm text-primary underline">Consulter les versions et notes de mise à jour</a>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-semibold">Comment installer Afrixa ?</h2>
          <ol className="list-decimal space-y-3 pl-5 text-sm leading-6 text-muted-foreground">
            <li>Appuie sur « Télécharger le fichier APK » et attends la fin du téléchargement.</li>
            <li>Ouvre le dossier « Téléchargements » de ton téléphone et sélectionne <strong className="text-foreground">Afrixa.apk</strong>.</li>
            <li>Si Android le demande, autorise temporairement ton navigateur à installer des applications inconnues.</li>
            <li>Reviens au fichier APK, appuie sur « Installer », puis ouvre Afrixa.</li>
          </ol>
          <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            Télécharge uniquement l'APK depuis les Releases officielles Afrixa. Pour mettre à jour l'application, télécharge la nouvelle version et installe-la par-dessus l'ancienne sans désinstaller Afrixa.
          </div>
        </section>
      </div>
    </main>
  );
}
