<div align="center">

<img src="lib/assets/logo.svg" alt="Logo TwitchIO" width="96" height="96">

# TwitchIO

**Les lives Twitch directement dans Stremio.**

Un addon auto-hébergé avec catalogues de lives, rediffusions, modes anti-pub, réglages vidéo et tableau de bord.

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2018-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Docker](https://img.shields.io/badge/Docker-pr%C3%AAt-2496ed?logo=docker&logoColor=white)](#-sur-un-vps-docker--wdook)
[![Stremio](https://img.shields.io/badge/Stremio-addon-7b5bf5?logo=stremio&logoColor=white)](https://www.stremio.com)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)](#-worker-cloudflare)
[![Twitch](https://img.shields.io/badge/Twitch-lives-9146ff?logo=twitch&logoColor=white)](https://www.twitch.tv)

[Démarrage rapide](#-démarrage-rapide) · [Dans Stremio](#-dans-stremio) · [Dans Jellyfin](#dans-jellyfin) · [VPS](#-sur-un-vps-docker--wdook) · [Worker Cloudflare](#-worker-cloudflare) · [Configuration](#-configuration) · [Sécurité](#-sécurité)

</div>

<br>

## ✨ Fonctionnalités

| | |
|---|---|
| 📺 **Lives dans Stremio** | Catalogues *Lives par jeu*, *Lives en français*, recherche de chaînes. Avec un compte Twitch lié : *Mes chaînes suivies*. |
| 📼 **Rediffusions** | Catalogues *Rediffusions* et *Mes rediffusions*, avec durée, date et jeu dans la description. |
| 🚫 **Anti-pub** | Cinq modes dans `/config` → Options. |
| 🎚️ **Qualité réglable** | Plafond jusqu’au 4K selon le mode et les qualités proposées par Twitch, 60 i/s, qualités fixes et audio seul. |
| 🧩 **Affichage des sources** | Quatre présentations dans Stremio : Classique, Compact, Détaillé, Sans emoji. |
| 🖥️ **Mode ordinateur** | Réglages pour Stremio PC et Nuvio (lecteurs mpv/ffmpeg), dont une seule piste audio. |
| ☁️ **Vidéo hors de ton serveur** | Un Worker Cloudflare télécharge les morceaux vidéo à ta place. |
| 🛠️ **Dashboard** | Statistiques, journal, santé des relais, utilisateurs, clés d'accès, suivi Cloudflare. |
| [**Esport**](Esport/README.md) | Calendriers de compétitions, directs Twitch et rediffusions Twitch ou YouTube. |
| 🎁 **En bonus** | Une page d'[alertes de live](#-bonus--alertes-de-live) (navigateur et Telegram) et un chat Twitch expérimental. |

## 🏗️ Architecture

Stremio parle à l'addon pour les catalogues et les sources. La vidéo, elle, passe soit par le Worker Cloudflare, soit directement chez Twitch (voir [Worker Cloudflare](#-worker-cloudflare)).

```mermaid
flowchart TB
    S["📺 Stremio · Nuvio"]
    A["TwitchIO<br/>(PC ou VPS)"]
    W["☁️ Worker Cloudflare"]
    R["Relais sans pub"]
    T[("Twitch")]
    S -->|"1 · catalogues et sources"| A
    A -->|"GraphQL, API"| T
    A -.->|"seulement en repli"| R
    S ==>|"2 · morceaux vidéo<br/>(mpv/ffmpeg, mode Cloudflare)"| W
    W -->|"CDN vidéo"| T
    S -.->|"mode Direct : chez Twitch"| T
    B["🌐 Navigateur · Telegram"] -.->|"/alerte"| A
```

## 🚀 Démarrage rapide

> Prérequis : [Node.js](https://nodejs.org) 18 ou plus.

```bash
npm ci --omit=dev
npm start
```

Sous Windows, double-clique simplement sur `start.bat`.

1. Au premier lancement, un fichier `.env` est créé avec un **mot de passe de dashboard** et une **clé de chiffrement**. Le mot de passe s'affiche aussi dans la console.
2. Ouvre `http://localhost:7000/config`. L’assistant te donne ton **lien d’installation** à coller dans Stremio.

Sur le même PC, Stremio accepte `http://localhost:7000`. Pour tes amis, ou pour Stremio sur un autre appareil, il faut une adresse **https** publique : un tunnel (Cloudflare Tunnel, ngrok, Tailscale Funnel…) vers le port 7000. Renseigne cette adresse dans le dashboard (*Paramètres → Configuration → Adresse publique*), puis redémarre.

## 📺 Dans Stremio

Une fois l'addon installé, tu trouves dans Stremio (type *TV*, et *Séries* pour les rediffusions) :

| Catalogue | Contenu |
|---|---|
| **TwitchIO · Lives par jeu** | les lives du moment, filtrables par jeu |
| **TwitchIO · Lives en français** | les lives francophones, filtrables par jeu |
| **TwitchIO · Lives** | recherche d'une chaîne par pseudo |
| **TwitchIO · Rediffusions** | recherche une chaîne pour voir ses rediffs, avec durée, date et jeu |
| **TwitchIO · Mes chaînes suivies** | tes suivis Twitch (compte Twitch lié) |
| **TwitchIO · Mes rediffusions** | tes chaînes suivies : ouvre-en une pour voir ses rediffs (compte Twitch lié) |

La fiche d'une chaîne propose des liens vers Twitch, le catalogue du jeu en cours et, si l'administrateur l'a activé, le Discord de l'addon.

**Les sources.** Pour chaque live, Stremio liste une source *Auto*, des qualités fixes (de 0 à 6 selon ton réglage) et *Audio seul*. Le nom indique la qualité, les images par seconde et si le flux est **sans pub** ou officiel. La présentation se choisit à l'étape *Affichage* : **Classique**, **Compact** (une ligne par source, idéal sur TV ou téléphone), **Détaillé** (spectateurs et jeu en cours) ou **Sans emoji**.

**Qualité.**

- Plafond de qualité (4K, 1440p, 1080p, 720p, 480p ou 360p) et option 60 i/s.
- Dans le dashboard, **Utilisateurs → Profils** permet de régler la latence de chaque profil enregistré. **Rapide** demande des segments plus courts à Twitch et réduit l’attente des qualités vidéo. **Stable** utilise le flux standard. **Automatique** suit le réglage du serveur et le tuner Jellyfin.
- À l’étape **Options**, choisis un mode pour les lives jusqu’à **1080p** et un autre pour les lives **1440p / 4K**. TwitchIO sélectionne le groupe selon les qualités réellement disponibles dans les limites de ton profil. Si ton plafond est de 1080p ou moins, le formulaire affiche seulement le premier groupe.
- Pour le **1440p ou le 4K**, active HEVC / AV1. Le 4K est disponible avec **Swap** ou **Direct Twitch** quand Twitch fournit cette qualité et que ton lecteur la prend en charge.
- **Mode ordinateur** : pour Stremio PC et Nuvio, avec le choix de qui télécharge la vidéo (voir [Worker Cloudflare](#-worker-cloudflare)).

| Groupe | Mode anti-pub | Lecture |
| --- | --- | --- |
| Jusqu’à 1080p | **Swap** | Pendant une pub, essaie les autres lecteurs Twitch un par un, puis les relais. |
| Jusqu’à 1080p | **Proxys HLS & Réseau** | Essaie les relais configurés avant le flux Twitch. |
| 1440p / 4K | **Swap** | Conserve la qualité native et bascule pendant les pubs si un flux de secours compatible répond. |
| 1440p / 4K | **Adblock VOD en direct** | Lit la rediffusion accessible jusqu’à 1440p, avec environ 30 secondes de retard. Revient au direct si la rediffusion est indisponible. |
| Les deux | **Désactivé (Direct Twitch)** | Lit le flux Twitch sans blocage publicitaire. |

**Ton profil.** Les réglages sont dans le lien d'installation : pas de compte obligatoire. Un profil enregistré (`/u/<id>`, protégé par mot de passe) permet de retrouver et modifier ses réglages plus tard.

## Dans le navigateur

Dans la configuration TwitchIO, ouvre **Regarder un live**. Avec ton profil enregistré, saisis le pseudo ou le lien Twitch de la chaîne. Le lecteur démarre en sourdine et propose un curseur pour remonter jusqu’à cinq minutes dans le direct, ainsi qu’un bouton **Revenir au direct**.

## Dans Jellyfin

### TwitchIO comme serveur (Infuse, Streamyfin, Rafale…)

Ouvre `/jellyfin`, colle le lien de ton profil et clique sur **Obtenir mon mot de passe**. Dans ton application, ajoute un serveur Jellyfin avec l’adresse de ton instance, le nom d’utilisateur de ton choix et ce mot de passe. Avec **Quick Connect**, saisis sur la page les 6 chiffres affichés par l’application. Les lives apparaissent dans les bibliothèques **Mes chaînes suivies**, **Lives en français** et **Top Twitch**. La bibliothèque **Rediffusions** présente chaque chaîne suivie comme une série (VOD et temps forts), avec reprise de lecture.

### Dans un serveur Jellyfin existant (tuner M3U)

1. Ouvre `/jellyfin` sur ton instance TwitchIO. Colle le lien `/u/<id>/manifest.json` de ton profil enregistré et choisis les listes à inclure.
2. Dans **Tableau de bord → TV en direct** de Jellyfin, ajoute un **tuner M3U** avec l’adresse de la liste des chaînes.
3. Ajoute un fournisseur **XMLTV** avec l’adresse du guide, puis actualise le guide. Si besoin, associe les chaînes depuis le menu du fournisseur. [Documentation Jellyfin](https://jellyfin.org/docs/general/server/live-tv/setup-guide/#mapping-channels)

Par défaut, la liste regroupe les chaînes suivies de ton compte Twitch lié et les lives en français. Tu peux aussi inclure les lives populaires. Les chaînes suivies restent dans la liste lorsqu’elles sont hors ligne. Le guide affiche les lives en cours et les créneaux annoncés par Twitch lorsqu’ils sont disponibles. La lecture HLS reprend les réglages de ton profil. Garde les deux adresses privées.

Avec un profil en mode **Automatique**, saisis `TwitchIO-Jellyfin` dans le champ **User-Agent** de ton tuner M3U pour accélérer le démarrage. TwitchIO envoie alors une seule qualité vidéo parmi celles autorisées par ton profil.

Dans **Aperçu M3U**, clique sur **Regarder** pour lancer le direct sans son. Le lecteur garde jusqu’à cinq minutes d’historique à partir de l’ouverture. **Revenir au direct** ramène la lecture près du bord du live. **Copier le tuner DVR** donne une playlist M3U de test pour la chaîne sélectionnée. L’accès à l’historique depuis Jellyfin dépend du lecteur utilisé.

Les mêmes adresses peuvent servir à configurer une source IPTV M3U dans Polyfin. [Documentation Polyfin](https://moodiness.github.io/polyfin/docs/iptv)

## 🐳 Sur un VPS (Docker / WDook)

Le dépôt contient un `Dockerfile` (Node 22 Alpine) et un `.env.example`.

**WDook** : *Nouveau projet* → choisis le dépôt. Les variables du `.env.example` sont préremplies, le port est `7000`. Laisse `ADMIN_PASSWORD` et `SECRET` vides : ils sont générés au premier démarrage (le mot de passe s'affiche dans `docker logs <conteneur>`).

**Docker seul**

```bash
docker build -t twitchio .
docker run -d --name twitchio --restart unless-stopped \
  -p 7000:7000 -v twitchio-data:/app/data twitchio
```

- `/app/data` est un **volume** : `data.json`, la copie de secours et le `.env` généré. Sans volume, tout est perdu à chaque mise à jour.
- Derrière Caddy (HTTPS), l'adresse publique est déduite de la requête : `PUBLIC_URL` est facultatif.
- Environ 60 Mo de RAM au repos. Tu peux limiter le conteneur (`--memory 256m --cpus 0.5`) ; le tas Node est déjà plafonné à 160 Mo.
- Le conteneur n'a pas `curl` : le contrôle de santé utilise `wget`.
- **Mise à jour automatique** : ajoute le webhook de WDook dans GitHub (*Settings → Webhooks*, `application/json`, secret vide). Chaque push sur `main` redéploie l'addon.

## ☁️ Worker Cloudflare

Pour que ton serveur ne télécharge pas les morceaux vidéo (bande passante), le Worker du dossier [`worker/`](worker/README.md) le fait à sa place pour les lecteurs mpv/ffmpeg (Stremio PC, Nuvio…). Les adresses sont chiffrées avec `SECRET` : ce n'est **pas** un relais ouvert.

Dans `/config` → *Options* → **Téléchargement de la vidéo** :

| Mode | Qui télécharge la vidéo |
|---|---|
| **Automatique** | le Worker dès qu'un lecteur mpv/ffmpeg est détecté |
| **Direct** | le lecteur, directement chez Twitch |
| **Serveur externe (Cloudflare)** | le Worker |
| **Via le serveur de l'addon** | ton serveur, avec une **clé d'accès** (dashboard → Vidéo) |

Installation, déploiement automatique par GitHub Actions, coût et suivi de la consommation : [`worker/README.md`](worker/README.md). Si le Worker ne répond pas, vérifie que son `SECRET` est identique à celui de l'addon.

## ⚙️ Configuration

Presque tout se règle dans le dashboard : **`/admin` → Paramètres → Configuration** (Cloudflare et Worker, API Twitch, relais personnalisés, adresse publique, port, journal de diagnostic). Les valeurs sont enregistrées dans `data/data.json`, les jetons et mots de passe y sont chiffrés avec `SECRET`. Tout est pris en compte immédiatement, sauf `PORT` et `HOST` (au prochain démarrage).

Le fichier `.env` ne garde que l'essentiel :

| Variable | Rôle |
|---|---|
| `ADMIN_PASSWORD` | mot de passe du dashboard `/admin` |
| `SECRET` | clé de chiffrement des jetons (la changer invalide les liens d'installation avec compte lié) |
| `DATA_DIR` | facultatif : dossier de `data.json` |
| `TELEGRAM_BOT_TOKEN` | facultatif : bot Telegram des alertes |

D'autres variables facultatives existent dans le `.env.example` : `PORT`, `PUBLIC_URL`, `SAVE_DELAY_MS` et les réglages expérimentaux du chat (`CHAT_SUBS`, `CHAT_DELAY_MS`, `CHAT_MAX_ROOMS`, `CHAT_BURN`, `BURN_*`). L'option `AUDIO_SINGLE` (dashboard → Configuration → Vidéo) ne laisse qu'**une piste audio** sur Stremio PC et Nuvio desktop, au lieu de « Track 1 … Track 5 ».

## 🎁 Bonus : alertes de live

En complément de l'addon, la page **`/alerte`** te prévient quand un streamer démarre un live. Ajoute jusqu'à 12 chaînes par navigateur et active les notifications. Le serveur vérifie les directs environ toutes les minutes et envoie une alerte au démarrage d'un live, avec le jeu et le titre. Le bouton **Envoyer un test** vérifie la réception.

<div align="center">

<img src="docs/alerte.png" alt="Page Alertes : recherche de streamers et rangée « Tendance en français »" width="680">

</div>

**Ajouter des chaînes**

- Cherche un streamer par pseudo ou colle le lien de sa chaîne.
- Parcours *Tendance en français* et *Populaires sur Twitch*.
- Ouvre une fiche streamer pour voir son calendrier Twitch et l'ajouter.
- Sous **Chaînes surveillées**, clique sur **Importer mes suivis Twitch** et utilise l’identifiant et le mot de passe de ton profil Stremio. Si ce profil est lié à Twitch, tu peux choisir les chaînes à importer.

**Retrouver ta liste sur tes appareils**

À l’ouverture de `/alerte`, connecte-toi ou clique sur **Créer un compte** pour choisir un pseudo et un mot de passe. La création récupère la liste, le lien Telegram et les notifications déjà configurés dans ce navigateur. Garde le code de récupération affiché à la création. **Mot de passe oublié** permet de l’utiliser une fois et d’en obtenir un nouveau.

La liste et les préférences de ton compte se synchronisent entre appareils. Telegram est lié au compte. Les notifications du navigateur s’activent sur chaque appareil et s’arrêtent sur celui où tu te déconnectes.

**Installer les catalogues Alertes dans Stremio**

Sur la page Alertes, ouvre **Catalogues Stremio** sous **Chaînes surveillées**. Saisis l’identifiant ou le lien d’installation de ta configuration TwitchIO et le mot de passe de ce profil. Installe ensuite **TwitchIO · Alertes** avec le lien personnel généré. **Alertes · En direct** affiche les chaînes de ta liste actuellement en live quand Stremio recharge le catalogue. **Alertes · Calendrier** affiche les lives annoncés par Twitch pour les 14 prochains jours, dans le fuseau de ton navigateur au moment de la liaison. Tu peux désactiver le lien depuis la même section.

**Affiner ce que tu reçois**

| Réglage | Effet |
|---|---|
| 🔕 **Sourdine** | Le bouton à côté d'une chaîne coupe ses alertes sans la retirer de la liste. |
| 🌙 **Heures calmes** | Aucune alerte entre deux heures, dans le fuseau de ton navigateur. |

Un live démarré pendant une sourdine ou des heures calmes est marqué comme vu : tu n'es pas notifié en retard quand tu réactives. Ces réglages valent pour le navigateur **et** pour Telegram.

<details>
<summary><b>📱 Notifications du navigateur</b></summary>

<br>

Les alertes arrivent page fermée, tant que le navigateur et le système autorisent les notifications en arrière-plan. Utilise l'adresse **HTTPS** de l'addon. Sur iPhone ou iPad, ajoute d'abord la page à l'écran d'accueil (menu de partage de Safari), puis ouvre l'icône pour activer les alertes. Les abonnements et la clé Push sont enregistrés dans le dossier de données.

</details>

<details>
<summary><b>✈️ Telegram</b></summary>

<br>

1. Envoie `/newbot` à [BotFather](https://t.me/BotFather). Choisis un nom et un identifiant qui se termine par `bot`.
2. Ouvre **Dashboard → Alertes → Bot Telegram**, colle le jeton complet, puis clique sur **Vérifier et enregistrer**. Le jeton est chiffré et la modification s’applique immédiatement. **Vérifier le bot** permet de contrôler le jeton enregistré.
3. Sur `/alerte`, choisis tes chaînes et clique sur **Connecter Telegram**. Ouvre le bot et appuie sur **Démarrer**, puis reviens sur la page et clique sur **Tester Telegram**.

Telegram marche seul ou avec les notifications du navigateur. Le bot répond à `/start`, `/statut` (chaînes surveillées et mises en sourdine), `/aide` et `/stop` (désactiver les alertes Telegram). Chaque alerte de live inclut un bouton pour ouvrir Twitch. Pour afficher aussi le bouton **Ouvrir mes alertes** dans les messages de configuration, renseigne l’**Adresse publique de l’addon** dans **Dashboard → Paramètres → Configuration**.

Utilise un bot dédié à cette instance de TwitchIO, qui reçoit ses messages via `getUpdates`. La variable `TELEGRAM_BOT_TOKEN` reste utilisable. Dès que tu enregistres ou désactives le bot dans le dashboard, ce réglage prend la priorité sur la variable.

</details>

<details>
<summary><b>🛠️ Côté administrateur</b></summary>

<br>

L'onglet **Alertes** du dashboard permet de changer le titre et l'introduction de la page et de mettre les envois en pause (le bouton *Enregistrer* ne s'active que si tu as modifié quelque chose). Le suivi, actualisé toutes les 30 secondes, affiche :

- l'état (Actif ou En pause), le nombre de navigateurs abonnés (Push), de comptes Telegram, de chaînes surveillées et de lives en cours, les alertes envoyées et le nombre de personnes qui ont réglé une sourdine ou des heures calmes ;
- la liste des chaînes surveillées, avec leur statut, le jeu et le titre du live en cours, et le nombre d'abonnés ;
- les 20 dernières alertes envoyées (chaîne, jeu, nombre d'envois Push et Telegram), depuis le démarrage du serveur.

Les lives commencés pendant la pause ne déclenchent pas d'alerte à la reprise.

Limites du serveur : 200 navigateurs, 12 chaînes par navigateur, 150 chaînes surveillées au total.

</details>

## 🗺️ Pages

| Adresse | Rôle |
|---|---|
| `/config` | pseudo, réglages, lien d'installation, test du serveur, liaison du compte Twitch |
| `/alerte` | alertes de live, découverte et recherche de streamers |
| `/admin` | dashboard : Dashboard, Utilisateurs, Journal, Relais, Vidéo, Diagnostic, Page config, Paramètres, Alertes |
| `/manifest.json` | manifeste de l'addon |
| `/u/<id>` | profil enregistré (réglages protégés par mot de passe) |
| `/test/<streamer>` | ce serveur obtient-il bien le flux d'un live ? |
| `/relais/<streamer>` | quels relais répondent ? |
| `/kicktest` | tests Kick (expérimental, mot de passe du dashboard) : un live, le catalogue des lives, les rediffusions, et les réglages (API officielle facultative) |

## 🔒 Sécurité

<details>
<summary><b>Voir les protections en place</b></summary>

<br>

- **En-têtes** : `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security` (en https) et une `Content-Security-Policy` sur `/config`, `/alerte` et `/admin`. Rien à ajouter dans le Caddyfile.
- **Connexion à un profil** : le mot de passe n'est pas gardé dans le navigateur, seulement un jeton de session aléatoire (10 minutes, renouvelé à l'usage). Mot de passe de 8 caractères minimum, haché (scrypt), 8 essais ratés par profil et 20 par adresse toutes les 10 minutes.
- **Mot de passe oublié** : *Utilisateurs → Réinitialiser le mdp* génère un **code à usage unique** valable 24 h. Tant qu'il n'est pas utilisé, le profil reste fermé.
- **CORS** : `Access-Control-Allow-Origin: *` seulement pour ce dont Stremio a besoin (manifeste, catalogues, flux, lecture), jamais pour `/api` ni `/admin`.
- **Clé d'accès** : vérifiée en `POST` (jamais dans l'adresse, donc jamais dans les journaux), 15 essais par minute et par adresse.
- **Alertes** : les abonnements Push doivent venir des services connus (FCM, Mozilla, Apple, Windows) ; requêtes limitées par adresse.

</details>

> ⚠️ Le cookie `auth-token` Twitch donne accès au compte. Ne le partage jamais, ni un lien d'installation qui contient un jeton lié.

## 💾 Données

Tout est dans `data/data.json` : statistiques, journal, utilisateurs, profils, réglages, abonnements aux alertes, logo et compte lié. Le fichier est relu à chaque démarrage.

- Écriture **atomique** peu après le dernier changement, et à l'arrêt.
- Copie de secours `data/data.bak.json` toutes les 10 minutes, restaurée automatiquement si `data.json` est illisible.
- Pour sauvegarder ou déplacer l'addon : copie le dossier `data` et le fichier `.env`.
- Les abonnements d'alerte sont des données personnelles : **Désactiver** sur `/alerte` ou `/stop` sur Telegram les supprime du serveur.

## 🔧 Fonctionnement et limites

> La lecture des lives utilise l'interface interne de Twitch : une méthode **non officielle**, qui peut cesser de fonctionner.

Les flux « sans pub » passent par des relais tiers (même liste que le script Twitch HLS Proxy), interrogés côté serveur : le lecteur ne contacte jamais le relais. Si un relais répond 403 pour une chaîne, il est écarté 10 minutes pour cette chaîne et l'addon passe au suivant, puis au flux officiel.

<details>
<summary><b>1440p (compte Twitch lié)</b></summary>

<br>

Sur `/config`, lie ton compte à l’étape Compte et active « Autoriser le 1440p / 4K (HEVC / AV1) ». L’addon propose les qualités renvoyées par Twitch. Le jeton est vérifié auprès de Twitch, chiffré en AES-256-GCM (clé `SECRET`, sinon `ADMIN_PASSWORD`) et placé dans ton lien d’installation. Les profils enregistrés le gardent aussi chiffré dans `data.json`. Changer `SECRET` invalide les liens existants.

</details>
