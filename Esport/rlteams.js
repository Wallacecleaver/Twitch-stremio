'use strict';
// Équipes du RLCS Club Championship 2027 (Kick-Off de Londres) : code court, région, autres noms et logo BLAST.
// `id` = identifiant d'équipe BLAST, lu sur les pages de match de blast.tv (décembre 2026).
const { norm } = require('./model');

const T = (name, code, region, id, ...aliases) => ({ name, code, region, id, aliases });
const TEAMS = [
  T('Karmine Corp', 'KC', 'EU', '5210d5ff-8eb6-416e-830b-9b6c253d54d2', 'KCorp'),
  T('Gentle Mates', 'M8', 'EU', '6a36b8f9-ce39-4e69-b8d6-97b1e645df3d'),
  T('Vitality', 'VIT', 'EU', 'd0beb0e4-fa3f-4efa-ac89-ce06c3ca58e6', 'Team Vitality'),
  T('Team Heretics', 'TH', 'EU', '9e90d148-f1e1-4a26-b6ad-04b29bc24c24', 'Heretics'),
  T('Ninjas in Pyjamas', 'NIP', 'EU', '66510de7-c546-4695-bda2-300afc4a7d5f'),
  T('Manchester City', 'MCI', 'EU', '84933f16-bc7c-4890-bb89-f40e05be939b', 'Man City'),
  T('All Gamers Global', 'AG', 'EU', 'cc7f92b8-a171-46e1-802e-51e2600cfa5d', 'All Gamers', 'AG.AL'),
  T('Geekay Esports', 'GK', 'EU', 'cd014633-e465-42ba-a184-224dfd58ea08', 'Geekay'),
  T('NRG', 'NRG', 'NA', '34636d6d-2d8a-4001-a000-0427f67c5463', 'NRG Esports'),
  T('Spacestation', 'SSG', 'NA', '16f9868c-8c2f-44e5-a3df-768b0121cec0', 'Spacestation Gaming'),
  T('Shopify Rebellion', 'SR', 'NA', 'eef8faf8-7af2-4d58-bf97-1dc6aeed7425'),
  T('Gen.G Mobil1 Racing', 'GEN.G', 'NA', 'be883d0f-c9b3-4d86-a245-d15b77c5b6e8', 'Gen.G'),
  T('FUT Esports', 'FUT', 'NA', '46fab2f6-fb01-4483-ab11-92a5c23feadb', 'FUT'),
  T('M80', 'M80', 'NA', 'e979dd2e-4e18-4afd-bdae-25399ed866fb'),
  T('Furia', 'FUR', 'SAM', 'e771063c-347a-4fc0-b44b-8f3f4dd00495', 'FURIA Esports'),
  T('FaZe Esports', 'FAZE', 'SAM', 'bbe0590d-1ca0-4714-9901-5a7e0382288b', 'FaZe Clan', 'FaZe'),
  T('PCS Stride', 'PCS', 'SAM', 'a86848fe-794a-4c12-aafb-c330b7d82ce8'),
  T('Team Falcons', 'FAL', 'MENA', 'e3d78c60-6d93-4575-86a4-108350818128', 'Falcons'),
  T('Twisted Minds', 'TM', 'MENA', '4e7c647a-c0ca-48a1-a8b4-54b1fde0b5f8'),
  T('Team Vision', 'VSN', 'MENA', '48655fe3-5549-483e-8e0b-da6411cfde5a', 'Vision'),
  T('Wildcard', 'WC', 'OCE', '1aca052a-c2af-47d9-83ef-813ce9d2e42d'),
  T('PWR', 'PWR', 'OCE', '6070bcea-f840-4813-aeb6-c2a06f025341'),
  T('Wolves Esports', 'WLV', 'APAC', '2aed6ad8-aae1-49cd-91b3-d77b23c024ae', 'Wolves'),
  T('Pioneers', 'PNR', 'SSA', '0f3ef234-7ded-4465-8357-22d7333ecd1e'),
];
const REGIONS = ['EU', 'NA', 'SAM', 'MENA', 'OCE', 'APAC', 'SSA'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const logoUrl = id => UUID.test(id || '') ? 'https://assets.blast.tv/images/teams/' + id + '?width=256&format=webp' : null;
const byName = new Map(TEAMS.flatMap(t => [t.name, ...t.aliases].map(name => [norm(name), t])));
const find = name => byName.get(norm(name)) || null;

module.exports = { TEAMS, REGIONS, find, logoUrl };
