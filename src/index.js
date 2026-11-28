import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
} from "discord.js";
import { config } from "./config.js";
import { closeDb, getDb } from "./database.js";
import { data as suiviCommandData } from "./commands/suivi.js";
import { handleDirectMessage } from "./handlers/dmHandler.js";
import { handleInteraction } from "./handlers/interactionHandler.js";
import { startScheduler, stopScheduler } from "./services/scheduler.js";
import { startHealthServer, stopHealthServer } from "./services/healthServer.js";
import { logger } from "./utils/logger.js";

if (!config.token) {
  logger.error("BOOT", "Token Discord manquant dans config.json (ou variable DISCORD_TOKEN).");
  process.exit(1);
}

// Initialiser et migrer la base SQLite dès le démarrage
getDb();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.DirectMessages,
  ],
  // Partials.Channel est OBLIGATOIRE en discord.js v14 pour recevoir les MP (MessageCreate en DM)
  partials: [Partials.Channel, Partials.Message],
});

async function deploySlashCommands() {
  if (!config.clientId) {
    logger.warn("DEPLOY", "clientId manquant : commandes slash non enregistrées.");
    return;
  }

  const rest = new REST({ version: "10" }).setToken(config.token);
  try {
    logger.info("DEPLOY", "Enregistrement de la commande /suivi...");
    await rest.put(Routes.applicationCommands(config.clientId), {
      body: [suiviCommandData.toJSON()],
    });
    logger.info("DEPLOY", "Commande /suivi enregistrée.");
  } catch (err) {
    logger.error("DEPLOY", "Échec de l'enregistrement des commandes slash", err);
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  logger.info(
    "BOT",
    `Connecté en tant que ${readyClient.user.tag}${config.ownerId ? ` (Propriétaire : ${config.ownerId})` : ""}`
  );
  if (config.restrictToAllowedUsers && config.allowedUserIds.length === 0) {
    logger.warn(
      "BOT",
      "restrictToAllowedUsers est activé mais aucun OWNER_ID / ALLOWED_USER_IDS n'est défini : personne ne pourra utiliser le bot tant qu'un ID n'est pas configuré."
    );
  }

  await deploySlashCommands();
  startScheduler(readyClient);
  startHealthServer(readyClient);

  if (config.notifyOnStartup && config.ownerId) {
    try {
      const owner = await readyClient.users.fetch(config.ownerId);
      await owner.send(`🟢 **Package Tracker v${config.version}** est en ligne ! Envoie-moi un numéro de suivi ici quand tu veux.`);
    } catch (err) {
      logger.warn("BOT", "Impossible d'envoyer le message de démarrage au propriétaire", err);
    }
  }
});

client.on(Events.MessageCreate, handleDirectMessage);
client.on(Events.InteractionCreate, handleInteraction);

client.on(Events.Error, (err) => {
  logger.error("DISCORD", "Erreur client Discord", err);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("BOT", `Arrêt propre (${signal})...`);
  stopScheduler();
  stopHealthServer();
  try {
    client.destroy();
  } catch {
    // ignore
  }
  closeDb();
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  logger.error("PROCESS", "Promesse rejetée non gérée", reason instanceof Error ? reason : String(reason));
});
process.on("uncaughtException", (err) => {
  logger.error("PROCESS", "Exception non capturée", err);
});

client.login(config.token).catch((err) => {
  logger.error("BOOT", "Impossible de se connecter à Discord", err);
  process.exit(1);
});
