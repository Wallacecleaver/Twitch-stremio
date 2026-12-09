# Esport dans TwitchIO

1. Dans **Dashboard → Esport**, coche **Autoriser Esport sur ce serveur**, puis enregistre.
2. Dans **/config → Esport**, active les catalogues pour ton profil et choisis les compétitions, tes favoris et la langue des sources. Les scores et classements sont masqués par défaut.
3. Ouvre les catalogues **Esport** dans Stremio. Si ton client affiche encore l’ancien manifeste, ouvre de nouveau le lien d’installation de ton profil.

Les directs Twitch suivent les réglages vidéo et anti-pub du profil. Le dashboard permet de choisir les compétitions et les chaînes, de vérifier les calendriers et de configurer la clé Osirion pour Fortnite. Les calendriers Riot et Osirion sont chargés à la demande. Les affiches générées nécessitent les dépendances facultatives installées par `npm ci` à la racine.

## Modifier Esport

| Fichier | Contenu |
|---|---|
| [`addon.js`](addon.js) | Catalogues, fiches, co-streams et sources de lecture |
| [`valorant.js`](valorant.js), [`fortnite.js`](fortnite.js) | Calendriers Riot (Valorant et LoL) et Fortnite |
| [`channels.js`](channels.js), [`teams.js`](teams.js) | Chaînes Twitch et équipes proposées par défaut |
| [`site.js`](site.js), [`prefs.js`](prefs.js) | Réglages du serveur et des profils Esport |
| [`pages/`](pages) | Onglet du dashboard et étape Esport de `/config` |
| [`poster.js`](poster.js), [`replay.js`](replay.js) | Affiches et listes de lecture des rediffusions |

[`index.js`](index.js) raccorde le module au manifeste, aux routes et au lecteur TwitchIO. Il utilise le stockage et le chiffrement partagés par TwitchIO.

Le moteur Esport provient du [dépôt Esportio](https://github.com/Wallacecleaver/esport-stremio/tree/36cbc9b45ecf44a0b00cef0b5905e6782fda4969).
