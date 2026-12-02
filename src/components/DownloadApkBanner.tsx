import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Download, X } from "lucide-react";

type ReleaseInfo = { tag_name?: string; assets?: Array<{ name?: string }> };

const RELEASE_API = "https://api.github.com/repos/moussaram/Afrixa/releases/latest";
const APK_URL = "https://github.com/moussaram/Afrixa/releases/latest/download/Afrixa.apk";
const DISMISSED_KEY = "afrixa-apk-banner-dismissed";

export function DownloadApkBanner() {
  const [version, setVersion] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (Capacitor.isNativePlatform() || !/Android/i.test(navigator.userAgent)) return;

    const controller = new AbortController();
    fetch(RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error("Release Afrixa indisponible");
        return response.json() as Promise<ReleaseInfo>;
      })
      .then((release) => {
        const hasApk = release.assets?.some((asset) => asset.name === "Afrixa.apk");
        if (!hasApk || !release.tag_name) return;
        setVersion(release.tag_name);
        setDismissed(localStorage.getItem(DISMISSED_KEY) === release.tag_name);
      })
      .catch(() => {
        // Le site reste utilisable même si l'API GitHub est temporairement indisponible.
      });

    return () => controller.abort();
  }, []);

  if (!version || dismissed) return null;

  return (
    <aside
      className="relative z-[100] flex items-center gap-3 bg-primary px-4 py-3 text-primary-foreground shadow-md"
      role="region"
      aria-label="Télécharger Afrixa pour Android"
    >
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-foreground/15">
        <Download className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Afrixa est disponible sur Android</p>
        <p className="text-xs text-primary-foreground/80">Dernière version : {version}</p>
      </div>
      <a
        href={APK_URL}
        className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-background px-3 py-2 text-sm font-semibold text-foreground"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        Télécharger
      </a>
      <button
        type="button"
        onClick={() => {
          localStorage.setItem(DISMISSED_KEY, version);
          setDismissed(true);
        }}
        className="rounded-md p-1 text-primary-foreground/80 hover:bg-primary-foreground/10"
        aria-label="Fermer la notification"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </aside>
  );
}
