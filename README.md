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

## Variables d'environnement

Copier `.env.example` vers `.env` et renseigner les variables `VITE_SUPABASE_*`. Ne jamais mettre de clé secrète dans le frontend ou dans une variable préfixée par `VITE_`. L'authentification réelle Supabase est utilisée en développement ; `VITE_AUTH_MOCK=true` active explicitement le compte fictif local et doit rester désactivé pour tester l'inscription, les OTP et les sessions réelles.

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

L'inscription par téléphone, la vérification du numéro et la récupération par SMS utilisent Supabase Auth. Le frontend appelle uniquement `signUp`, `verifyOtp`, `resend` et `signInWithOtp` ; Supabase génère et vérifie les OTP, puis transmet les SMS au fournisseur configuré. Aucune table OTP maison ni aucun appel Twilio direct depuis le navigateur ne doivent être ajoutés.

### Configuration obligatoire du projet Supabase hébergé

1. Ouvrir Supabase Dashboard → Authentication → Providers → Phone et activer Phone.
2. Choisir le fournisseur SMS **Twilio** (Programmable Messaging) et renseigner côté Supabase le Account SID, l'Auth Token et le Message Service SID configurés dans Twilio. Ne jamais copier ces secrets dans GitHub, le frontend, `.env` ou une variable `VITE_*`.
3. Dans Twilio, créer un Messaging Service, y associer un expéditeur SMS autorisé et utiliser son SID dans Supabase. Vérifier que le compte Twilio est actif et que les destinations visées sont autorisées.
4. Dans Twilio Console → Messaging → Settings → Geo Permissions, autoriser uniquement les pays réellement desservis par Afrixa. Vérifier les règles de destination et l'état du compte avant les essais internationaux.
5. Dans Supabase, activer la confirmation des numéros de téléphone, choisir un OTP de 6 chiffres et une durée d'expiration adaptée. Le modèle SMS doit contenir `{{ .Code }}`, par exemple : `Votre code Afrixa est {{ .Code }}. Ne le partagez avec personne.`
6. Régler les limites d'envoi et de vérification selon le trafic attendu, conserver le délai anti-renvoi côté interface et activer CAPTCHA pour limiter les abus et les coûts SMS.
7. Enregistrer la configuration puis tester avec un numéro de test Supabase ou un numéro réel autorisé par Twilio. Vérifier les journaux Auth de Supabase et les logs Messaging de Twilio en cas d'échec.

**Important :** Twilio Programmable Messaging et Twilio Verify sont deux intégrations différentes. Le code actuel est prévu pour le fournisseur SMS Twilio standard configuré dans Supabase. Ne sélectionnez pas Twilio Verify dans le tableau de bord sans adapter les identifiants et valider le mode de vérification correspondant. Supabase documente aussi Twilio Verify comme option dédiée aux OTP.

Le code gère maintenant les erreurs courantes de fournisseur SMS non configuré, de fournisseur Phone désactivé, de quota/rate limit, de CAPTCHA, de code expiré et de connexion réseau. Les secrets Twilio restent exclusivement dans le tableau de bord Supabase.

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
```

## Règles de projet

- TypeScript pour le code applicatif.
- Les appels API externes sensibles passent par les Edge Functions Supabase.
- Les clés secrètes ne sont jamais exposées dans le client.
- Les tables Supabase utilisent RLS.
- L'interface reste en français et les prix locaux sont affichés en FCFA.


## Application Android (APK)

Le projet Android Capacitor est versionné dans `android/` avec l'identifiant permanent `app.afrixa.mobile`. Le nom affiché est `Afrixa`. Ne pas modifier l'identifiant de package après publication : les mises à jour doivent conserver le même package et la même clé de signature.

### Générer et tester un APK de debug

```sh
npm ci
npm run build
npx cap sync android
cd android
./gradlew assembleDebug
```

Le workflow prépare aussi les icônes natives à partir de `public/afrixa-icon.png` (image carrée d'au moins 1024 × 1024 px) avec `@capacitor/assets`. Le fichier de test est généré dans `android/app/build/outputs/apk/debug/app-debug.apk`. Il est destiné aux tests et n'est pas le fichier à distribuer comme mise à jour publique.

### Publier une version Android signée

Créer une clé de signature Android une seule fois et la sauvegarder hors du dépôt (ne jamais la régénérer pour les mises à jour) :

```sh
keytool -genkeypair -v -keystore afrixa-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias afrixa
base64 -w 0 afrixa-release.jks
```

Copier la sortie Base64 dans `ANDROID_KEYSTORE_BASE64`, puis configurer les secrets GitHub suivants dans Settings → Secrets and variables → Actions :

- `ANDROID_KEYSTORE_BASE64` : fichier keystore encodé en Base64
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Ne jamais committer le keystore, ses mots de passe ou un fichier `.jks` dans Git.

Après configuration des secrets, créer et pousser un tag de version, par exemple `v1.0.0`. Le workflow `.github/workflows/android-apk.yml` compile l'application, signe `Afrixa.apk`, calcule son SHA-256 et publie le fichier dans GitHub Releases. Les builds de pull request produisent uniquement un APK debug en artifact temporaire.

### Téléchargement depuis le site

Sur les navigateurs Android, le site vérifie la dernière GitHub Release publique. Si celle-ci contient `Afrixa.apk`, une bannière de téléchargement apparaît. Le lien stable utilisé est :

`https://github.com/moussaram/Afrixa/releases/latest/download/Afrixa.apk`

La bannière est masquée dans l'application native Afrixa et peut être fermée par l'utilisateur. Une nouvelle version GitHub Release réaffiche la bannière.

### Mise à jour Android

Chaque nouvelle version doit utiliser le même `applicationId` (`app.afrixa.mobile`), la même clé de signature et un `versionCode` supérieur. Le workflow utilise le numéro d'exécution GitHub comme `versionCode` et le tag comme `versionName`. Android demandera à l'utilisateur de confirmer l'installation de la mise à jour téléchargée.


### Test initial APK build

Le workflow Android se déclenche automatiquement sur un push de cette branche et sur les pull requests vers `main`. Il produit un APK debug en artifact GitHub Actions, sans nécessiter les secrets de signature Release. Télécharger l'artifact `Afrixa-debug-<commit>` depuis le run pour installer et tester sur un appareil Android. Les tests d'installation et de mise à jour sur appareil réel nécessitent ensuite un APK Release signé avec la clé persistante.
