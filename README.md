# Afrixa

Afrixa est une application mobile-first de social commerce pour l'Afrique francophone : vidéos, marketplace communautaire, messagerie, live commerce et paiements.

## Stack

- Frontend : React, Vite, TypeScript, Tailwind CSS, shadcn/ui
- Backend : Supabase Auth, PostgreSQL, Realtime, Row Level Security et Edge Functions
- Paiements locaux en XOF : FedaPay (checkout hébergé)
- Paiements diaspora : Stripe, à intégrer
- Vidéo : upload TUS et lecture HLS via Cloudflare Stream
- Notifications Web : Firebase Cloud Messaging
- Adresses de livraison : Google Places Autocomplete (nouveau)
- Modération d'images : Google Cloud Vision SafeSearch
- Live audio/vidéo : Agora RTC Web SDK
- Mesure d’usage : Firebase Analytics, désactivée sans consentement
- Chat de live : temps réel à intégrer

## Démarrage local

```sh
npm install
npm run dev
```

L'application démarre par défaut sur `http://localhost:8080/`.

## Déploiement Cloudflare Workers

Afrixa utilise **Workers Static Assets** pour publier le frontend Vite sur Cloudflare Workers. Wrangler lit la configuration `wrangler.jsonc`, compile les ressources statiques depuis `./dist` et active le fallback SPA nécessaire aux routes React Router. Cette configuration ne remplace pas le backend Supabase : Auth, PostgreSQL, Realtime et Edge Functions restent sur Supabase.

### Déploiement manuel

```sh
npm install
npm run cf:deploy
```

Le script `cf:deploy` construit d'abord l'application, puis lance `wrangler deploy`. Lors de la première utilisation, Wrangler demandera l'authentification Cloudflare.

Pour lancer le serveur local Workers :

```sh
npm run build
npm run cf:dev
```

### Déploiement automatique depuis GitHub

Dans Cloudflare Dashboard → Workers & Pages → Create application → Connect to Git, sélectionner le dépôt `moussaram/Afrixa`, puis utiliser :

- Root directory : `/`
- Build command : `npm run build`
- Deploy command : `npx wrangler@4 deploy`

Le répertoire de sortie est défini dans `wrangler.jsonc` (`./dist`) ; il n'est donc pas nécessaire de configurer un second répertoire de publication dans Wrangler.

### Variables de build

Les variables publiques utilisées par Vite doivent être renseignées dans les variables d'environnement de build Cloudflare, notamment celles présentes dans `.env.example` :

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY` (ou `VITE_SUPABASE_PUBLISHABLE_KEY`, selon la configuration du projet)
- Les variables publiques `VITE_FIREBASE_*` nécessaires
- `VITE_GOOGLE_MAPS_API_KEY`, si Google Maps est activé

Les variables préfixées par `VITE_` sont intégrées au bundle navigateur et ne doivent contenir aucun secret. Ne pas ajouter de clé FedaPay secrète, de clé de compte de service Firebase, de jeton Cloudflare ou de secret Supabase dans les variables frontend. Les secrets serveur restent dans Supabase Edge Functions.

### Routage et limites de cette première configuration

- Les routes frontend inconnues renvoient vers `index.html` grâce à `not_found_handling: single-page-application`.
- Les fichiers compilés sont servis comme ressources statiques par Workers.
- Les API sensibles continuent d'être traitées par les Supabase Edge Functions.
- Aucun serveur Node.js permanent ni endpoint API personnalisé n'est ajouté dans cette étape. Un Worker avec code serveur pourra être ajouté ultérieurement si Afrixa en a besoin.

## Variables d'environnement

Copier `.env.example` vers `.env` et renseigner les variables `VITE_SUPABASE_*`. Ne jamais mettre de clé secrète dans le frontend ou dans une variable préfixée par `VITE_`.

Configurer dans les secrets Supabase Edge Functions :

```text
FEDAPAY_API_BASE_URL=https://sandbox-api.fedapay.com
FEDAPAY_SECRET_KEY=...
FEDAPAY_WEBHOOK_SECRET=...
AFRIXA_PUBLIC_URL=https://<domaine-public-de-l-app>
FEDAPAY_PAYOUTS_ENABLED=false
```

Pour la production, utiliser l'URL API FedaPay de production fournie pour le compte marchand. Configurer le webhook FedaPay vers `https://<project-ref>.supabase.co/functions/v1/fedapay-webhook` et définir le secret de signature correspondant dans `FEDAPAY_WEBHOOK_SECRET`. La fonction vérifie la signature et relit la transaction côté serveur.

Les versements aux vendeurs restent désactivés tant que FedaPay n'a pas activé l'API Payout pour le compte marchand. Après activation et configuration des moyens de versement propres à chaque vendeur, définir `FEDAPAY_PAYOUTS_ENABLED=true`.

Appliquer les migrations de `supabase/migrations` avant de déployer les Edge Functions. Le checkout doit être créé et vérifié côté serveur ; le navigateur ne constitue pas une preuve de paiement.

## Vérification SMS (Supabase Auth + Twilio)

L'inscription et la récupération par téléphone utilisent les OTP générés et vérifiés par Supabase Auth. Configurez le fournisseur SMS Twilio dans Supabase Dashboard → Authentication → Providers → Phone ; les identifiants Twilio restent dans cette configuration serveur et ne vont jamais dans les variables `VITE_*`. Activez la confirmation des numéros, définissez les limites d'envoi et activez CAPTCHA pour limiter les abus. Le code n'implémente pas de table OTP parallèle.

## Vidéos (Cloudflare Stream)

L'upload utilise un lien TUS à usage unique créé par une Edge Function authentifiée. Les vidéos de 500 Mo maximum sont envoyées par blocs directement à Cloudflare ; le token API Cloudflare reste côté serveur. Appliquer la migration `20261010100000_cloudflare_stream.sql`, déployer `create-cloudflare-upload`, `complete-cloudflare-upload` et `delete-cloudflare-upload`, puis configurer `CF_STREAM_ACCOUNT_ID`, `CF_STREAM_API_TOKEN` (permission Stream Write) et `CF_STREAM_CUSTOMER_CODE` dans les secrets Edge Functions. La vidéo reste non publiée jusqu'à la fin du traitement et à la modération.

## Notifications push (Firebase Cloud Messaging)

Le client web s'inscrit aux notifications FCM via Firebase Installation IDs (FID), enregistrés dans `user_fcm_tokens`. L'activation se fait à la demande de l'utilisateur dans Paramètres et requiert HTTPS ainsi qu'un navigateur compatible. Pour Analytics, renseigner aussi `VITE_FIREBASE_MEASUREMENT_ID` depuis la configuration de l'application Web Firebase.

Les paramètres `VITE_FIREBASE_*` du `.env` sont la configuration publique de l'application Web Firebase. Ne jamais placer de clé privée de compte de service Firebase ou de clé serveur FCM dans le frontend. Activer l'API Firebase Cloud Messaging HTTP v1 et accorder au compte de service le rôle Firebase Cloud Messaging API Admin. Ajouter `FIREBASE_PROJECT_ID`, le JSON de compte de service dans `FIREBASE_SERVICE_ACCOUNT_JSON` et un secret aléatoire dans `FCM_WEBHOOK_SECRET` aux secrets Edge Functions.

Pour envoyer les notifications déjà créées par l'application, configurer une Database Webhook Supabase sur `public.notifications`, événement `INSERT`, vers `https://<project-ref>.supabase.co/functions/v1/send-push-notification`. Ajouter l'en-tête `x-afrixa-webhook-secret` avec la même valeur que `FCM_WEBHOOK_SECRET`. Cette fonction utilise FCM HTTP v1 côté serveur et supprime les installations FCM expirées.

## Adresses (Google Maps Platform)

Définir `VITE_GOOGLE_MAPS_API_KEY` avec une clé de navigateur restreinte par référent HTTP, activer Maps JavaScript API et Places API (New), et configurer la facturation Google Maps Platform. L'autocomplétion est limitée aux pays d'Afrique de l'Ouest/Centrale utilisés ici ; la saisie manuelle reste disponible si Google Maps est absent ou inaccessible. Appliquer la migration `20261010120000_order_delivery_coordinates.sql` pour enregistrer latitude et longitude des adresses sélectionnées.

## Modération d'images (Google Cloud Vision)

Configurer `GOOGLE_VISION_API_KEY` uniquement dans les secrets des Edge Functions et activer Cloud Vision API côté Google Cloud. Déployer `moderate-image`. La sélection d'une couverture de live est vérifiée côté serveur (fichier limité à 5 Mo) : les résultats évidents sont bloqués et les cas ambigus refusés avec demande de revue, car le projet n'a pas encore de file d'examen humain. En cas d'indisponibilité du service, l'image n'est pas acceptée. Réutiliser `moderateImage` avant toute future publication d'image de profil, produit ou story.

## Lives audio/vidéo (Agora RTC)

Appliquer la migration `20261010140000_agora_live_setup.sql`, activer l'authentification des privilèges de co-hôte dans Agora Console, et définir `AGORA_APP_ID` et `AGORA_APP_CERTIFICATE` comme secrets des Edge Functions. Déployer `get-agora-token`. Le navigateur ne reçoit qu'un jeton RTC lié à la session et à l'utilisateur ; les spectateurs n'obtiennent que le privilège de rejoindre, tandis que le créateur obtient les privilèges audio/vidéo. Les jetons durent une heure et sont renouvelés pendant un live. Les accès abonnés/vie privée sont vérifiés par la fonction.

## Statistiques d'usage (Firebase Analytics)

Configurer `VITE_FIREBASE_MEASUREMENT_ID` et activer Google Analytics dans Firebase. La collecte reste désactivée tant qu'une personne n'a pas activé « Partager des données de mesure » dans Paramètres → Confidentialité. Les événements portent sur les pages, lectures/likes vidéos, consultation de produits, achats confirmés, abonnements, recherches et accès aux lives ; les noms, coordonnées, identifiants de compte et textes saisis ne sont pas transmis. Les données pseudonymes propres au SDK Firebase/Google peuvent être collectées après consentement.

## Scripts

```sh
npm run dev
npm run build
npm run lint
npm run preview
npm run cf:dev
npm run cf:deploy
```

## Règles de projet

- TypeScript pour le code applicatif.
- Les appels API externes sensibles passent par les Edge Functions Supabase.
- Les clés secrètes ne sont jamais exposées dans le client.
- Les tables Supabase utilisent RLS.
- L'interface reste en français et les prix locaux sont affichés en FCFA.

## Modération automatique des vidéos (Gemini sur Google Cloud)

La fonction `moderate-video` analyse chaque vidéo (images, son, titre, description) avant publication : acceptée, refusée, ou envoyée à un modérateur en cas de doute (`/moderation`). En cas d'erreur, rien n'est publié.

1. Google Cloud : activer la facturation, l'API Vertex AI et Cloud Storage ; créer un bucket **privé** (avec une règle de suppression après 1 jour) et un compte de service ayant les rôles « Vertex AI User » et « Storage Object Admin » sur ce bucket.
2. Secrets Edge Functions : `GOOGLE_SERVICE_ACCOUNT_JSON`, `MODERATION_GCS_BUCKET`, `MODERATION_CRON_SECRET` (chaîne aléatoire), et en option `GEMINI_MODEL` (défaut `gemini-3.8-flash`).
3. Appliquer les migrations puis déployer `moderate-video`.
4. Planifier l'appel chaque minute (SQL Editor, après activation de `pg_cron` et `pg_net`) :

```sql
select cron.schedule('moderate-videos', '* * * * *', $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/moderate-video',
    headers := '{"x-afrixa-cron-secret": "<MODERATION_CRON_SECRET>"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
```

## Confirmation automatique et paiement du vendeur

5 jours après l'expédition, sans confirmation ni litige, la commande est confirmée automatiquement et le vendeur est payé. L'acheteur reçoit un rappel la veille.

1. Secrets Edge Functions : `ESCROW_CRON_SECRET` (chaîne aléatoire) et `FEDAPAY_PAYOUTS_ENABLED=true` (virements activés sur le compte FedaPay).
2. Appliquer les migrations et déployer `release-escrow`.
3. Planifier l'appel chaque heure (`pg_cron` et `pg_net`) :

```sql
select cron.schedule('release-escrow', '7 * * * *', $$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/release-escrow',
    headers := '{"x-afrixa-cron-secret": "<ESCROW_CRON_SECRET>"}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
```

## Sons

- Base et bucket : migration `20261229140000_sounds.sql` (bucket public `sounds`, 10 Mo, fichiers audio).
- Analyse automatique des sons envoyés : redéployer la fonction `moderate-video` (un son traité à chaque passage du cron).
- Un son envoyé n'est visible qu'après approbation. Les sons signalés ou douteux apparaissent dans la page de modération.
- Toute vidéo publique approuvée sans son reçoit un « Son original » réutilisable si son auteur l'autorise.
- Limites : l'analyse automatique n'est pas une reconnaissance d'empreinte musicale ; le son choisi est joué avec la vidéo par le lecteur, il n'est pas mixé dans le fichier.

## Messagerie et appels

- Migration `20261230100000_messaging.sql` : statuts envoyé/reçu/lu, suppression, blocage, signalement, appels, bucket privé `chat-media` (25 Mo).
- Redéployer les fonctions `get-agora-token` (appels, secrets `AGORA_APP_ID` et `AGORA_APP_CERTIFICATE`) et `send-push-notification`.
- Notifications push : webhook de base de données sur les insertions de `notifications` vers `send-push-notification`, secret `FCM_WEBHOOK_SECRET`.
- Un appel ne sonne en direct que si l'application est ouverte ; sinon la personne reçoit une notification.
- Les fichiers de discussion ne passent pas par la modération automatique.

## Chaîne financière

- Migration `20261231100000_finance_hardening.sql`, puis redéployer `fedapay-webhook` et `release-escrow`.
- Le créateur reçoit 1 FCFA par coin (cadeaux et pourboires). La base refuse tout réglage qui reverserait plus de 80 % du prix du coin le moins cher.
- Revenus des vues : calculés chaque semaine par la tâche planifiée `release-escrow` (une vue payée une seule fois, 5 vidéos par spectateur et par créateur, comptes créés avant la semaine), disponibles après 7 jours.
- Retirable = minimum entre le portefeuille et le journal `financial_ledger`.
- Un versement bloqué se relance depuis la page Modération, après vérification chez FedaPay.

Contrôle des soldes gonflés avant mise en production (SQL, lignes à vérifier à la main) :

```sql
select w.user_id, w.balance, public.creator_withdrawable(w.user_id) as justifie
from public.creator_wallet w where w.balance > public.creator_withdrawable(w.user_id);

select e.user_id, sum(e.amount) as cadeaux_ancien_tarif
from public.creator_earnings e
where e.type in ('gift_received','tip_received') and e.created_at < '2026-12-31'
group by e.user_id order by 2 desc;
```

## Achat groupé

- Migration `20261231200000_group_campaigns.sql` (activer `pg_cron` avant, pour la clôture chaque minute), puis redéployer `fedapay-webhook` et `release-escrow`.
- Le participant paie à l'inscription. La campagne réussit dès qu'elle est complète, ou à l'échéance (+ 15 min) si le minimum de paiements est atteint ; sinon tout le monde est remboursé.
- Le vendeur ne peut préparer une commande qu'après la réussite.
- Remboursements : virement automatique vers le Mobile Money du participant quand `FEDAPAY_PAYOUTS_ENABLED=true`, au passage de `release-escrow` (planifier toutes les 10 minutes). En cas d'échec, le modérateur rembourse depuis FedaPay. Ne pas rembourser à la main un virement en cours.
- Les frais FedaPay d'une campagne échouée sont à la charge de la plateforme.
