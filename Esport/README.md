# Esport dans TwitchIO

1. Dans **Dashboard → Esport**, coche **Autoriser Esport sur ce serveur**. Choisis les compétitions une par une ou utilise **Rocket League uniquement**, puis enregistre.
2. Dans **/config → Esport**, active les catalogues pour ton profil et choisis les compétitions, tes favoris et la langue des sources. Les scores et classements sont masqués par défaut.
3. Ouvre les catalogues **Esport** dans Stremio. Si ton client affiche encore l’ancien manifeste, ouvre de nouveau le lien d’installation de ton profil.

Les directs Twitch suivent les réglages vidéo et anti-pub du profil. Le dashboard permet de choisir les compétitions et les chaînes, de vérifier les calendriers et de configurer la clé Osirion pour Fortnite. Les calendriers Riot et Osirion sont chargés à la demande. Les affiches générées nécessitent les dépendances facultatives installées par `npm ci` à la racine.

La recherche Stremio retrouve un match par équipe, jeu, compétition ou phase, par exemple `KC vs Fnatic`. Les catalogues Esport transversaux proposent un filtre par jeu si plusieurs jeux sont activés. Pour suivre la LFL sur un serveur déjà configuré, active **LFL (LoL)** dans le dashboard, puis dans les profils qui ont une sélection personnalisée.

Le panneau **Sources de calendrier** montre l’état de chaque source et la date de sa dernière lecture complète. Un calendrier en cache peut rester visible pendant une panne. La section **Événements Fortnite manuels** permet de saisir plusieurs sessions et les chaînes de diffusion, avec les horaires de Paris.

## Page /Esport

`https://<ton-serveur>/Esport` permet à chacun de composer son propre addon Esport, séparé du manifest TwitchIO :

1. Connexion directement sur `/Esport` (les mêmes comptes que la page Alertes).
2. Dans **Paramètres**, coller le lien (ou l’identifiant) de son manifest TwitchIO et le mot de passe du profil. Les lives suivent les réglages vidéo de ce profil.
3. Choisir un jeu, un tournoi, puis ses équipes (celles du tournoi). Les casteurs de l’équipe sont cochés d’office, on peut en retirer ou en ajouter.
4. **Générer mon manifest** (`/e/<clé>/manifest.json`).

Catalogues : direct officiel (casteurs officiels français et anglais), matchs de mes équipes, rediffusions, rediffusions de mes équipes. Les changements de choix ne demandent pas de réinstaller. La page est toujours active avec toutes les compétitions, même si Esport n’est pas coché dans le dashboard (cet interrupteur concerne le manifest TwitchIO).

Les casteurs d’office viennent des co-streamers par équipe du dashboard et de [`channels.js`](channels.js) (`TEAM`).

## Rocket League

Une nouvelle configuration sélectionne uniquement Rocket League. Le dashboard propose des cases distinctes pour les Opens et qualifications, les Majors, le Championnat du monde, le Club Championship et l’Esports World Cup. Les sélections déjà enregistrées sont conservées. Les profils qui ont choisi une liste personnalisée peuvent modifier leur sélection dans `/config`.

Le calendrier [BLAST](https://blast.tv/rl/tournaments) fournit les rencontres et leurs liens de diffusion quand ils sont publiés (l'ancienne adresse rocketleague.blast.tv sert de repli). Le [calendrier officiel](https://www.rocketleague.com/competitive/schedule) de rocketleague.com complète la liste : dates, lieu, nombre d'équipes et dotation des tournois, et tournois pas encore listés par BLAST. Les tournois en cours ou à venir sont toujours lus ; les éditions terminées sont limitées par catégorie. Les logos des compétitions et des événements viennent des images officielles des tournois BLAST.

La saison 2027 est le **Club Championship** : Kick-Off de Londres (9–13 décembre 2026), Club League régionale à partir de janvier 2027, puis Club Finale. Tout est rangé dans la catégorie Club Championship, avec les qualifications Kick-Off Open.

Les chaînes par défaut suivent le casting du Club Kick-Off. Quand de nouvelles chaînes par défaut arrivent, une liste déjà personnalisée dans le dashboard les reçoit une seule fois ; enregistre l'onglet pour confirmer ou retire celles que tu ne veux pas.

Les directs Twitch utilisent la lecture TwitchIO. Un match terminé peut proposer une rediffusion Twitch ou YouTube.

## Modifier Esport

| Fichier | Contenu |
|---|---|
| [`addon.js`](addon.js) | Catalogues, fiches, co-streams et sources de lecture |
| [`valorant.js`](valorant.js), [`fortnite.js`](fortnite.js) | Calendriers Riot (Valorant et LoL) et Fortnite |
| [`rocketleague.js`](rocketleague.js) | Calendriers BLAST et rocketleague.com, logos des tournois et liens de diffusion Rocket League |
| [`channels.js`](channels.js), [`teams.js`](teams.js) | Chaînes Twitch et équipes proposées par défaut |
| [`web.js`](web.js), [`pages/web.html`](pages/web.html) | Page /Esport et son manifest personnel |
| [`site.js`](site.js), [`prefs.js`](prefs.js) | Réglages du serveur et des profils Esport |
| [`pages/`](pages) | Onglet du dashboard et étape Esport de `/config` |
| [`poster.js`](poster.js), [`replay.js`](replay.js) | Affiches et listes de lecture des rediffusions |

[`index.js`](index.js) raccorde le module au manifeste, aux routes et au lecteur TwitchIO. Il utilise le stockage et le chiffrement partagés par TwitchIO.

Lance les tests avec `node --test Esport/test/*.test.js`.

Le moteur Esport provient du [dépôt Esportio](https://github.com/Wallacecleaver/esport-stremio/tree/36cbc9b45ecf44a0b00cef0b5905e6782fda4969).

Les équipes Rocket League (codes, régions, autres noms, logos BLAST) sont dans `Esport/rlteams.js`. Chaque équipe a ses casteurs dans sa langue (`TEAM.rl` dans `Esport/channels.js`). Pendant un match en direct, les casteurs des équipes en live sur Rocket League sont proposés, ainsi que les flux officiels quand BLAST ne précise pas la chaîne.
