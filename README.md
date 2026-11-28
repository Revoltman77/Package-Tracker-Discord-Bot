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
- **Cartes visuelles PNG dark-mode + mini-carte du trajet France** — Générées côté serveur (`sharp` + SVG) avec barre de progression, **mini-carte vectorielle du parcours entre agences françaises** (via l'API publique gratuite `geo.api.gouv.fr` mise en cache dans SQLite + distance en km), chronologie complète, lieux, commentaires et encarts *Livraison jour J* / *Point de retrait* / *Code retrait*.
- **Code de retrait / Chrono Pass & point relais ultra-pratique** — Enregistre ton code PIN Chrono Pass ou casier (`code #1 4829` ou bouton **`🔑 Code retrait`**), ouvre l'itinéraire Google Maps en 1 clic (**`🧭 Itinéraire`**), reçois des **rappels automatiques à J+3 et J+6** avant retour expéditeur, et archive en 1 clic (**`✅ Colis récupéré`**).
- **Auto-import par e-mail (IMAP lecture seule)** — Compatible **Gmail** (via mot de passe d'application), **Outlook / Hotmail**, **Yahoo**, **iCloud**, **Orange**, **Free**, **SFR**, **La Poste**, **Infomaniak**… Détecte automatiquement les numéros de suivi, les noms de marchands et même les codes Chrono Pass dans tes e-mails de confirmation **sans marquer tes e-mails comme lus**.
- **Briefing matinal, heures silencieuses & alertes multi-canaux** — Briefing synthétique à 8h, mode nuit (`QUIET_HOURS=23:00-07:00`) qui met en attente les scans nocturnes jusqu'au matin, alerte *colis bloqué* après 5 jours sans mouvement, plus alertes externes optionnelles **SMS Free Mobile** et **ntfy.sh**.
- **Statistiques, export CSV, colis associés & écosystème Homelab / Home Assistant** — `/suivi stats`, `/suivi exporter` (CSV Excel FR), `/suivi tester` (valide tous les canaux en 1 clic), **Webhooks signés HMAC-SHA256** (n8n, Make, Node-RED, Discord), **intégration native Home Assistant** (capteur auto `sensor.package_tracker` + événement `package_tracker_update` + `notify.*`), **API HTTP REST** (dont `POST /api/packages` pour Raccourcis iOS / Tasker) et **badges SVG dynamiques** pour Homepage / Homarr / Dashy.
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
| `code <#id\|numéro> <code\|off>` | Enregistrer ou effacer un code retrait / Chrono Pass |
| `transporteur <#id\|numéro> <nom>` | Changer le transporteur d'un colis (ex : `transporteur #2 chronopost`) |
| `renommer <#id\|numéro> <nom>` | Renommer un colis suivi |
| `stop <#id\|numéro>` | Arrêter le suivi d'un colis |
| `stats` | Voir tes statistiques et délais moyens par transporteur |
| `brief` | Afficher immédiatement le briefing synthétique de tes colis actifs |
| `emails` | Forcer une synchronisation IMAP immédiate |
| `tester [canal]` | Tester Webhook, Home Assistant, SMS Free & ntfy avec latence |
| `export` | Télécharger l'historique complet en CSV (compatible Excel FR) |
| `sante` | Santé du bot, canaux actifs, IMAP et taille SQLite |
| `aide` | Afficher le récapitulatif des commandes |

### Boutons interactifs sous chaque colis

- `🔄 Actualiser` — Interroge le transporteur et met la carte à jour sur place
- `📜 Historique` — Affiche toutes les étapes détaillées (dates, lieux, codes, commentaires)
- `✏️ Renommer` — Ouvre une fenêtre pour nommer / renommer le colis
- `🚚 Transporteur` — Ouvre un menu pour changer et verrouiller le transporteur
- `🔑 Code retrait` — Ouvre une fenêtre pour enregistrer/modifier un code Chrono Pass ou locker
- `🔗 Suivi en ligne` / `📍 Localiser le camion` — Ouvre la page officielle du transporteur (et directement la carte du camion Chronopost le jour de la livraison)
- `🧭 Itinéraire` — Ouvre l'adresse du point relais dans Google Maps (quand un point de retrait est détecté)
- `✅ Colis récupéré` — Marque un colis disponible en point relais comme récupéré et l'archive en 1 clic
- `➕ Suivre <id>` — Ajoute en 1 clic un colis associé / relais détecté (Chronopost groupé ou Cainiao → La Poste)
- `📮 Code postal` — Modifie le code postal associé (affiché pour Colis Privé)
- `🗑️ Arrêter` — Archive le colis et stoppe les notifications

### Commandes slash (`/suivi`)

Utilisables en MP comme sur un serveur :
- `/suivi ajouter numero:<id> [nom] [transporteur] [codepostal]`
- `/suivi liste` · `/suivi briefing`
- `/suivi verifier numero:<id> [codepostal]`
- `/suivi actualiser` · `/suivi emails`
- `/suivi code colis:<id|numéro> [valeur]`
- `/suivi transporteur colis:<id|numéro> transporteur:<choix> [codepostal]`
- `/suivi codepostal [code]`
- `/suivi renommer colis:<id|numéro> nom:<nouveau nom>`
- `/suivi supprimer colis:<id|numéro>`
- `/suivi archives` · `/suivi stats` · `/suivi exporter` · `/suivi tester` · `/suivi sante` · `/suivi aide`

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
| `NIGHT_CHECK_INTERVAL_MINUTES` | ❌ | `30` | Fréquence ralentie pendant `QUIET_HOURS` (hors colis en livraison) |
| `QUIET_HOURS` | ❌ | `""` | Heures silencieuses (ex : `23:00-07:00`) : diffère les notifications nocturnes jusqu'au matin |
| `MORNING_BRIEF_HOUR` | ❌ | `8` | Heure locale du briefing matinal (`0`-`23`, ou `off`) |
| `PICKUP_REMINDER_DAYS` | ❌ | `3,6` | Rappels auto en point relais à J+3 et J+6 (`off` pour désactiver) |
| `STALE_PACKAGE_DAYS` | ❌ | `5` | Alerte si aucun nouveau scan pendant X jours (`0` pour désactiver) |
| `ENABLE_ROUTE_MAP` | ❌ | `true` | Affiche la mini-carte du trajet France sur les cartes PNG |
| `EDIT_LIVE_MESSAGE` | ❌ | `false` | Édite le dernier message MP sur place pour les mises à jour intermédiaires |
| `HEALTH_PORT` | ❌ | `0` | Port HTTP de l'API Homelab, Badges SVG & `/health` (`0` = off, ex : `3080`) |
| `API_TOKEN` | ❌ | `""` | Token Bearer pour `/api/*` (requis pour `POST /api/packages`) |
| `DISCORD_CHANNEL_ID` | ❌ | `""` | Salon Discord optionnel pour dupliquer les alertes (sans exposer les codes retrait privés) |
| `WEBHOOK_URL` / `WEBHOOK_SECRET` | ❌ | `""` | Un ou plusieurs webhooks (Discord auto-embed, n8n, Make, Home Assistant) + signature HMAC-SHA256 |
| `HOME_ASSISTANT_URL` / `HOME_ASSISTANT_TOKEN` | ❌ | `""` | Intégration native HA (capteur `sensor.package_tracker`, événement `package_tracker_update`, `HOME_ASSISTANT_NOTIFY_SERVICE`) |
| `FREE_MOBILE_USER` / `FREE_MOBILE_PASS` | ❌ | `""` | Alertes SMS Free Mobile (ou `FREE_MOBILE_RECIPIENTS=moi:user:pass,...`) |
| `NTFY_SERVER` / `NTFY_TOPIC` / `NTFY_TOKEN` | ❌ | `""` | Notifications push ntfy.sh (serveur public ou privé) |
| `EXTERNAL_ALERTS_CRITICAL_ONLY` | ❌ | `true` | Limite SMS/ntfy aux événements clés (livraison jour J, relais, incident, livré, rappels) |
| `IMAP_ENABLED` / `IMAP_USER` / `IMAP_PASS` | ❌ | `false` | Auto-import des colis par e-mail (voir guide Gmail / Outlook ci-dessous) |
| `IMAP_HOST` / `IMAP_MAILBOX` | ❌ | auto / `INBOX` | Hôte IMAP auto-détecté pour Gmail, Outlook, Yahoo, iCloud, Orange, Free, SFR, La Poste, Infomaniak |

---

## 📧 Configuration de l'auto-import par e-mail (Gmail, Outlook, Yahoo, Orange, Free…)

Le bot se connecte en **IMAP lecture seule** (`IMAP_MARK_SEEN=false` : il ne marque jamais vos e-mails comme lus) et détecte automatiquement les numéros de suivi, les noms de marchands et même les codes Chrono Pass dans vos confirmations d'expédition.

### Avec Gmail (recommandé : créer un libellé `Colis`)
1. Active la **Validation en deux étapes** sur ton compte Google.
2. Va dans **Compte Google → Sécurité → Mots de passe des applications** ([myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)) et génère un mot de passe d'application de 16 caractères dédié au bot *(n'utilise jamais ton mot de passe Gmail principal)*.
3. Renseigne dans `.env` (ou Dokploy Environment) :
   ```env
   IMAP_ENABLED=true
   IMAP_USER=ton.adresse@gmail.com
   IMAP_PASS=xxxx xxxx xxxx xxxx
   # Optionnel : surveiller uniquement un libellé Gmail (ou laisser INBOX)
   IMAP_MAILBOX=INBOX
   ```
   *(L'hôte `imap.gmail.com` et le port `993` sont détectés automatiquement !)*

### Autres fournisseurs supportés automatiquement
| Fournisseur | Hôte auto-détecté | Remarque |
| :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | Mot de passe d'application Google requis |
| **iCloud** | `imap.mail.me.com` | Mot de passe d'application Apple requis |
| **Yahoo** | `imap.mail.yahoo.com` | Mot de passe d'application Yahoo requis |
| **Orange / Free / SFR / La Poste / Infomaniak** | Auto-détecté | Activer l'accès IMAP dans les paramètres webmail |
| **Autres (OVH, Proton Bridge, domaine perso…)** | Définir `IMAP_HOST` | Port `993` (`IMAP_SECURE=true`) ou port personnalisé |

---

## 🏠 Intégration Homelab, Webhooks & Home Assistant

### 1. Home Assistant (Mode natif — zéro YAML requis pour le capteur !)
Renseigne simplement dans `.env` / Dokploy :
```env
HOME_ASSISTANT_URL=http://homeassistant.local:8123
HOME_ASSISTANT_TOKEN=votre_jeton_acces_longue_duree
# Optionnel : notifier directement un appareil HA
HOME_ASSISTANT_NOTIFY_SERVICE=notify.mobile_app_mon_telephone
```
Le bot crée et met à jour automatiquement **`sensor.package_tracker`** (nombre de colis actifs, liste des colis du jour J et en point relais) **et** déclenche l'événement natif **`package_tracker_update`** à chaque mouvement — parfait pour une automatisation TTS (Google Home / Alexa) ou flash LED :

```yaml
automation:
  - alias: "Annonce livraison colis du jour"
    trigger:
      - platform: event
        event_type: package_tracker_update
        event_data:
          event: out_for_delivery
    action:
      - service: tts.speak
        data:
          message: "Ton colis {{ trigger.event.data.package.name or trigger.event.data.package.carrierLabel }} est en cours de livraison aujourd'hui !"
```

### 2. Webhooks universels (Discord, n8n, Make, Node-RED…)
Configure `WEBHOOK_URL` (plusieurs URLs possibles séparées par virgules) et optionnellement `WEBHOOK_SECRET` :
- **Webhook Discord** (`discord.com/api/webhooks/...`) : envoyé automatiquement en embed riche !
- **Autres URLs** : `POST` JSON structuré avec en-têtes `X-PackageTracker-Event` et `X-PackageTracker-Signature: sha256=<hmac>`.
- Valide ta configuration en 1 seconde avec **`/suivi tester`**.

### 3. API HTTP Homelab & Badges SVG (`HEALTH_PORT=3080`)
| Endpoint | Auth | Usage |
| :--- | :---: | :--- |
| `GET /health` | Public | Healthcheck JSON pour **Uptime Kuma** / **Dokploy** |
| `GET /api/summary` | `API_TOKEN`* | Résumé plat prêt pour **Home Assistant REST Sensor** / dashboards |
| `GET /api/packages` | `API_TOKEN`* | Liste des colis actifs (`?status=all` ou `?status=delivered`) |
| `GET /api/packages/:id` | `API_TOKEN`* | Détail complet + historique d'un colis |
| `GET /api/stats` | `API_TOKEN`* | Statistiques & délais moyens transporteurs (Grafana / Homepage) |
| `POST /api/packages` | **`API_TOKEN` requis** | Ajouter un colis depuis **Raccourcis Apple (iOS)**, **Tasker**, **n8n** ou **Home Assistant** |
| `GET /badge/active.svg` | Public | Badge SVG dynamique (`Colis suivis \| 2 (1 jour J)`) pour **Homepage / Homarr / Dashy** |
| `GET /badge/<REF>.svg` | Public | Badge SVG dynamique pour un colis précis |

Exemple d'ajout à distance (Raccourci iOS / `curl` / n8n) :
```bash
curl -X POST http://mon-homelab:3080/api/packages \
  -H "Authorization: Bearer MON_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"trackingId":"XY123456789FR","name":"Clavier","pickupCode":"4829"}'
```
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
