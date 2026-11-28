<div align="center">

# 📦 Package Tracker [Discord Bot]

**Envoie simplement un numéro de suivi en message privé (MP) à ton bot Discord : il détecte automatiquement le transporteur, l'enregistre et te notifie à chaque modification avec une carte visuelle dark-mode.**

[![Node.js](https://img.shields.io/badge/Node.js-22.5%2B%20%7C%2024-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](./Dockerfile)
[![CI](https://github.com/Revoltman77/Package-Tracker-Discord-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Revoltman77/Package-Tracker-Discord-Bot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

</div>

---

## ✨ Fonctionnalités

- **Détection automatique en MP direct** — Colle un numéro de suivi (`XY123456789FR`), un numéro avec un nom (`6A12345678901 Clavier mécanique`), un lien de suivi, ou plusieurs numéros à la fois (1 par ligne).
- **Notifications temps réel à chaque changement** — Planificateur adaptatif (toutes les 10 min en transit, **accéléré toutes les 4 min le jour de livraison**) qui détecte :
  - chaque nouvelle étape / scan
  - les changements de statut, avancées de progression et l'entrée en tournée livreur
  - l'apparition ou la modification de la date de livraison estimée / relivraison / créneau
  - l'attribution ou le changement de point relais
  - les alertes / incidents (embed rouge)
  - la livraison finale (embed vert + archivage automatique)
  - édition sur place optionnelle du message MP (`EDIT_LIVE_MESSAGE=true`) pour les mises à jour intermédiaires
- **Suivi jour J enrichi Chronopost** — Dès qu'un colis Chronopost passe *En cours de livraison*, la carte PNG affiche un encart dédié (mode de livraison, Chrono Pass sécurisé, créneau si annoncé) et un bouton **`📍 Localiser le camion`** ouvre directement la carte live Chronopost en 1 clic.
- **Cartes visuelles PNG dark-mode** — Générées côté serveur (`sharp` + SVG) dans le thème sombre de Discord avec barre de progression, chronologie complète, lieux, commentaires et encarts *Livré le* / *Point de retrait*.
- **Correction manuelle du transporteur** — Si l'auto-détection se trompe (ou pour forcer un transporteur précis), un bouton **`🚚 Transporteur`** sous chaque colis permet de changer de transporteur en 1 clic et de verrouiller ce choix.
- **Support Colis Privé sans clé API** — Gestion du code postal par défaut (`cp 75001`) ou à la volée (`Q12345678901 75001 Mon colis`).
- **Base de données SQLite embarquée** — Aucun serveur de base de données externe requis (`node:sqlite` natif de Node.js), persistance prête pour Docker / Dokploy.
- **Mode privé ou partagé** — Verrouillable sur un ou plusieurs IDs Discord (`OWNER_ID` / `ALLOWED_USER_IDS`) ou ouvert à tous.
- **Aucun intent privilégié requis** — Fonctionne en MP uniquement avec `Guilds` + `DirectMessages` et `Partials.Channel` (pas besoin d'activer *Message Content Intent*).

---

## 🚚 Transporteurs supportés

### Suivi en direct gratuit (sans clé API)

| Transporteur | Détection auto | Détails récupérés |
| :--- | :---: | :--- |
| **Chronopost** | ✅ | Agences exactes, codes postaux, commentaires, instructions & date de relivraison, mode (Chrono Pass…), point relais, colis groupés + bouton `📍 Localiser le camion` le jour J (WS officiel + SSU) |
| **Colissimo** | ✅ | Étapes complètes, barre de progression officielle, livraison estimée, colis en attente de prise en charge |
| **La Poste** *(Lettre suivie, Courrier, International)* | ✅ | Suivi unifié La Poste + gestion des envois pas encore scannés |
| **Colis Privé** | ✅ | Suivi officiel gratuit via code postal (`cp 75001`) |
| **GLS** | ✅ | Historique FR/EU, lieux, estimation, point relais |
| **Cainiao** *(AliExpress, Temu, Shein, Yanwen, China Post…)* | ✅ | Étapes internationales, pays d'origine/destination, transporteurs |
| **bpost** *(Belgique)* | ✅ | Historique, statut, point de retrait |
| **PostNL** *(Pays-Bas / Europe)* | ✅ | Historique et statut d'acheminement |

### Détection de format + suivi en direct via clé API gratuite (optionnel)

| Transporteur | Sans clé API | Avec clé gratuite optionnelle |
| :--- | :--- | :--- |
| **DHL** *(Express, Paket, eCommerce)* | Reconnaissance du format + lien direct | Suivi live via `DHL_API_KEY` ([developer.dhl.com](https://developer.dhl.com/)) ou `TRACK17_API_KEY` |
| **Mondial Relay, DPD, UPS, FedEx, Relais Colis, Vinted Go, Amazon** | Reconnaissance du format + lien direct + mise en attente | Suivi live (+2 500 transporteurs) via `TRACK17_API_KEY` ([17TRACK](https://api.17track.net/), palier gratuit disponible) |

---

## 💬 Utilisation sur Discord

### En message privé (MP)

Envoie directement ton numéro au bot :

```text
XY123456789FR
6A12345678901 Clavier mécanique
Q12345678901 75001 Chaussures
https://www.laposte.fr/outils/suivre-vos-envois?code=6A12345678901 Écran
```

Raccourcis texte disponibles en MP :

| Commande MP | Action |
| :--- | :--- |
| `liste` | Afficher tous les colis actifs (avec menu déroulant interactif) |
| `refresh` | Vérifier immédiatement tous les colis actifs |
| `archives` | Consulter les colis livrés / archivés |
| `cp <code postal>` | Enregistrer ton code postal par défaut (pour Colis Privé) |
| `transporteur <#id\|numéro> <nom>` | Changer le transporteur d'un colis (ex : `transporteur #2 chronopost`) |
| `renommer <#id\|numéro> <nom>` | Renommer un colis suivi |
| `stop <#id\|numéro>` | Arrêter le suivi d'un colis |
| `aide` | Afficher le récapitulatif des commandes |

### Boutons interactifs sous chaque colis

- `🔄 Actualiser` — Interroge le transporteur et met la carte à jour sur place
- `📜 Historique` — Affiche toutes les étapes détaillées (dates, lieux, codes, commentaires)
- `✏️ Renommer` — Ouvre une fenêtre pour nommer / renommer le colis
- `🚚 Transporteur` — Ouvre un menu pour changer et verrouiller le transporteur
- `📮 Code postal` — Modifie le code postal associé (affiché pour Colis Privé)
- `🔗 Suivi en ligne` / `📍 Localiser le camion` — Ouvre la page officielle du transporteur (et directement la carte du camion Chronopost le jour de la livraison)
- `🗑️ Arrêter` — Archive le colis et stoppe les notifications

### Commandes slash (`/suivi`)

Utilisables en MP comme sur un serveur :
- `/suivi ajouter numero:<id> [nom] [transporteur] [codepostal]`
- `/suivi liste`
- `/suivi verifier numero:<id> [codepostal]`
- `/suivi actualiser`
- `/suivi transporteur colis:<id|numéro> transporteur:<choix> [codepostal]`
- `/suivi codepostal [code]`
- `/suivi renommer colis:<id|numéro> nom:<nouveau nom>`
- `/suivi supprimer colis:<id|numéro>`
- `/suivi archives`
- `/suivi aide`

---

## 🚀 Installation & Déploiement

### Prérequis Discord

1. Crée une application sur le [Discord Developer Portal](https://discord.com/developers/applications).
2. Dans l'onglet **Bot**, génère un token (`DISCORD_TOKEN`).
3. Dans l'onglet **General Information**, récupère l'**Application ID** (`DISCORD_CLIENT_ID`).
4. Invite le bot sur au moins un serveur partagé avec toi (ou active *User Install* dans **Installation**) pour pouvoir lui envoyer des MP.
5. Récupère ton ID utilisateur Discord (Paramètres Discord → Avancés → *Mode développeur* → clic droit sur ton profil → *Copier l'identifiant*).

---

### Option 1 : Lancer en local (Node.js 22.5+ / 24)

```bash
git clone https://github.com/Revoltman77/Package-Tracker-Discord-Bot.git
cd Package-Tracker-Discord-Bot
npm install
cp config.example.json config.json
```

Édite ensuite `config.json` avec ton token, ton `clientId` et ton `ownerId`, puis démarre le bot :

```bash
npm start
```

> Pour le développement avec rechargement automatique : `npm run dev`

---

### Option 2 : Docker Compose (recommandé pour auto-hébergement)

```bash
git clone https://github.com/Revoltman77/Package-Tracker-Discord-Bot.git
cd Package-Tracker-Discord-Bot
cp .env.example .env
# Édite .env avec tes identifiants Discord
docker compose up -d --build
```

La base SQLite (`./data/tracker.db`) et les logs (`./logs/`) sont automatiquement persistés sur l'hôte.

---

### Option 3 : Déploiement sur Dokploy

1. Crée une application liée à ce dépôt GitHub (`branch: main`).
2. Dans **Build Type**, sélectionne **`Dockerfile`** (`Dockerfile` à la racine).
3. Dans **Environment**, renseigne tes variables (voir tableau ci-dessous, au minimum `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` et `OWNER_ID`).
4. Dans **Advanced → Mounts**, ajoute deux volumes persistants pour conserver la base SQLite entre chaque redéploiement :
   - Volume `package-tracker-data` → `/app/data`
   - Volume `package-tracker-logs` → `/app/logs`
5. Clique sur **Deploy** !

---

## ⚙️ Configuration (Variables d'environnement)

Toutes les options de `config.json` peuvent être configurées via variables d'environnement (prioritaires sur `config.json`, idéal pour Docker / Dokploy).

| Variable | Requis | Défaut | Description |
| :--- | :---: | :---: | :--- |
| `DISCORD_TOKEN` | ✅ | — | Token du bot Discord |
| `DISCORD_CLIENT_ID` | ✅ | — | Application ID du bot (pour enregistrer `/suivi`) |
| `OWNER_ID` | Recommandé | `""` | ID Discord principal autorisé à utiliser le bot |
| `ALLOWED_USER_IDS` | ❌ | `""` | Liste d'IDs Discord supplémentaires séparés par des virgules |
| `RESTRICT_TO_ALLOWED_USERS` | ❌ | `true` | Mettre `false` pour autoriser n'importe quel utilisateur |
| `CHECK_INTERVAL_MINUTES` | ❌ | `10` | Fréquence de vérification des colis en minutes (min. `2`) |
| `DELIVERY_CHECK_INTERVAL_MINUTES` | ❌ | `4` | Fréquence accélérée le jour J quand le colis est *En cours de livraison* (min. `2`) |
| `EDIT_LIVE_MESSAGE` | ❌ | `false` | Mettre `true` pour éditer le dernier message MP sur place lors des mises à jour intermédiaires (les alertes clés envoient toujours un nouveau MP) |
| `DEFAULT_POSTAL_CODE` | ❌ | `""` | Code postal par défaut pour Colis Privé (modifiable aussi en MP via `cp`) |
| `NOTIFY_ON_STARTUP` | ❌ | `false` | Envoyer un MP au propriétaire à chaque démarrage du bot |
| `LOG_LEVEL` | ❌ | `INFO` | Niveau de logs : `DEBUG`, `INFO`, `WARN`, `ERROR` |
| `DATA_DIR` | ❌ | `./data` | Dossier de stockage de la base SQLite (`tracker.db`) |
| `LOG_DIR` | ❌ | `./logs` | Dossier de stockage des logs quotidiens |
| `LAPOSTE_API_KEY` | ❌ | `""` | Clé API officielle Okapi La Poste (optionnelle) |
| `DHL_API_KEY` | ❌ | `""` | Clé API officielle DHL Unified Tracking (optionnelle) |
| `TRACK17_API_KEY` | ❌ | `""` | Clé API 17TRACK v2.2 pour +2 500 transporteurs (optionnelle) |

---

## 🗂️ Architecture du projet

```text
├── Dockerfile                     # Image Node 24 + polices Linux pour sharp/SVG
├── docker-compose.yml             # Déploiement Docker clé en main
├── config.example.json            # Modèle de configuration locale
├── .env.example                   # Modèle de variables d'environnement
├── src/
│   ├── index.js                   # Point d'entrée Discord.js + arrêt propre
│   ├── config.js                  # Chargement config/env + catalogue transporteurs
│   ├── database.js                # Couche SQLite (node:sqlite) + migrations auto
│   ├── commands/
│   │   └── suivi.js               # Commande slash /suivi
│   ├── handlers/
│   │   ├── dmHandler.js           # Traitement des MP et raccourcis texte
│   │   └── interactionHandler.js  # Boutons, menus déroulants et modals
│   ├── services/
│   │   ├── diffEngine.js          # Détection fine de chaque modification
│   │   ├── cardGenerator.js       # Génération de cartes PNG dark-mode (sharp)
│   │   ├── messageBuilder.js      # Embeds, boutons, menus et modals Discord
│   │   ├── packageService.js      # Logique métier (ajout, refresh, changement transporteur)
│   │   └── scheduler.js           # Vérification périodique + présence Discord
│   ├── trackers/
│   │   ├── index.js               # Orchestrateur multi-providers + enrichissement
│   │   ├── detector.js            # Extraction MP/URL + classification des formats
│   │   ├── types.js               # Normalisation, hash, classification statuts, retry HTTP
│   │   └── providers/             # Chronopost, La Poste, Colis Privé, GLS, Cainiao, bpost, PostNL, DHL, 17TRACK
│   └── utils/
│       ├── format.js              # Formatage dates FR, barres de progression, échappement XML
│       └── logger.js              # Logs console colorés + fichiers quotidiens
└── tests/
    └── test-trackers.js           # Suite de tests unitaires (sans dépendances externes)
```

---

## 🧪 Tests

```bash
npm test
```

Pour tester en plus un numéro de suivi réel en local :

```bash
LIVE_TRACKING_ID=TON_NUMERO npm test
# Ou avec code postal pour Colis Privé :
LIVE_TRACKING_ID=TON_NUMERO LIVE_POSTAL_CODE=75001 npm test
```

---

## 🤝 Contribuer

Les contributions (nouveaux transporteurs, améliorations de détection, corrections) sont les bienvenues ! Consulte [CONTRIBUTING.md](./CONTRIBUTING.md) pour la marche à suivre.

## 📄 Licence

Distribué sous licence **MIT**. Voir [LICENSE](./LICENSE) pour plus d'informations.
