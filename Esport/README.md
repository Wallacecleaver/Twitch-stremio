# Esport dans TwitchIO

1. Dans **Dashboard → Esport**, coche **Autoriser Esport sur ce serveur**. Choisis les compétitions une par une ou utilise **Rocket League uniquement**, puis enregistre.
2. Dans **/config → Esport**, active les catalogues pour ton profil et choisis les compétitions, tes favoris et la langue des sources. Les scores et classements sont masqués par défaut.
3. Ouvre les catalogues **Esport** dans Stremio. Si ton client affiche encore l’ancien manifeste, ouvre de nouveau le lien d’installation de ton profil.

Les directs Twitch suivent les réglages vidéo et anti-pub du profil. Le dashboard permet de choisir les compétitions et les chaînes, de vérifier les calendriers et de configurer la clé Osirion pour Fortnite. Les calendriers Riot et Osirion sont chargés à la demande. Les affiches générées nécessitent les dépendances facultatives installées par `npm ci` à la racine.

La recherche Stremio retrouve un match par équipe, jeu, compétition ou phase, par exemple `KC vs Fnatic`. Les catalogues Esport transversaux proposent un filtre par jeu si plusieurs jeux sont activés. Pour suivre la LFL sur un serveur déjà configuré, active **LFL (LoL)** dans le dashboard, puis dans les profils qui ont une sélection personnalisée.

Le panneau **Sources de calendrier** montre l’état de chaque source et la date de sa dernière lecture complète. Un calendrier en cache peut rester visible pendant une panne. La section **Événements Fortnite manuels** permet de saisir plusieurs sessions et les chaînes de diffusion, avec les horaires de Paris.

## Rocket League

Une nouvelle configuration sélectionne uniquement Rocket League. Le dashboard propose des cases distinctes pour les Opens et qualifications, les Majors, le Championnat du monde, le Club Championship et l’Esports World Cup. Les sélections déjà enregistrées sont conservées. Les profils qui ont choisi une liste personnalisée peuvent modifier leur sélection dans `/config`.

Le calendrier [BLAST](https://rocketleague.blast.tv/tournaments) fournit les rencontres récentes et leurs liens de diffusion quand ils sont publiés. Les directs Twitch utilisent la lecture TwitchIO. Un match terminé peut proposer une rediffusion Twitch ou YouTube.

## Modifier Esport

| Fichier | Contenu |
|---|---|
| [`addon.js`](addon.js) | Catalogues, fiches, co-streams et sources de lecture |
| [`valorant.js`](valorant.js), [`fortnite.js`](fortnite.js) | Calendriers Riot (Valorant et LoL) et Fortnite |
| [`rocketleague.js`](rocketleague.js) | Calendrier BLAST et liens de diffusion des rencontres Rocket League |
| [`channels.js`](channels.js), [`teams.js`](teams.js) | Chaînes Twitch et équipes proposées par défaut |
| [`site.js`](site.js), [`prefs.js`](prefs.js) | Réglages du serveur et des profils Esport |
| [`pages/`](pages) | Onglet du dashboard et étape Esport de `/config` |
| [`poster.js`](poster.js), [`replay.js`](replay.js) | Affiches et listes de lecture des rediffusions |

[`index.js`](index.js) raccorde le module au manifeste, aux routes et au lecteur TwitchIO. Il utilise le stockage et le chiffrement partagés par TwitchIO.

Lance les tests avec `node --test Esport/test/*.test.js`.

Le moteur Esport provient du [dépôt Esportio](https://github.com/Wallacecleaver/esport-stremio/tree/36cbc9b45ecf44a0b00cef0b5905e6782fda4969).
