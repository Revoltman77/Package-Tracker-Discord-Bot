import { ActivityType } from "discord.js";
import { config, getCarrierMeta } from "../config.js";
import { countAllActivePackages, getAllActivePackages, getPackageById } from "../database.js";
import { buildCardSafe, refreshPackage } from "./packageService.js";
import { buildPackageMessage } from "./messageBuilder.js";
import { logger } from "../utils/logger.js";

const IN_FLIGHT_PACKAGES = new Set();
let cycleRunning = false;
let intervalHandle = null;
let initialTimeoutHandle = null;

/**
 * Met à jour le statut d'activité Discord du bot avec le nombre de colis suivis.
 */
export function updateBotPresence(client) {
  if (!client?.user) return;
  try {
    const activeCount = countAllActivePackages();
    const text =
      activeCount > 0
        ? `${activeCount} colis en suivi · MP ton numéro`
        : "Envoie un numéro de suivi en MP";
    client.user.setActivity(text, { type: ActivityType.Watching });
  } catch (err) {
    logger.debug("PRESENCE", "Impossible de mettre à jour la présence", err);
  }
}

/**
 * Envoie une notification MP propre à l'utilisateur directement via son userId (sans dépendre d'un dm_channel_id).
 */
export async function notifyUserUpdate(client, pkg, trackingData, changes) {
  try {
    const user = await client.users.fetch(pkg.user_id);
    if (!user) return false;

    const cardBuffer = await buildCardSafe(trackingData, pkg.name);
    const payload = buildPackageMessage(pkg, trackingData, {
      mode: "update",
      changes,
      cardBuffer,
    });

    await user.send(payload);
    logger.info(
      "NOTIFY",
      `MP envoyé à ${pkg.user_id} pour #${pkg.id} (${pkg.tracking_id}) — ${changes.summaryLines.length} changement(s)`
    );
    return true;
  } catch (err) {
    logger.error("NOTIFY", `Impossible d'envoyer le MP à ${pkg.user_id} pour #${pkg.id}`, err);
    return false;
  }
}

async function notifyPersistentError(client, pkg, errMessage) {
  try {
    const user = await client.users.fetch(pkg.user_id);
    if (!user) return;
    const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
    await user.send(
      `⚠️ **Problème répété de suivi** pour **${pkg.name || pkg.tracking_id}** (${carrierMeta.name}, \`#${pkg.id}\`) : ` +
        `le transporteur n'a pas répondu depuis ${pkg.consecutive_errors} vérifications (*${errMessage}*). Je continue d'essayer automatiquement.`
    );
  } catch (err) {
    logger.error("NOTIFY", `Impossible d'envoyer l'alerte erreur à ${pkg.user_id}`, err);
  }
}

/**
 * Vérifie un colis spécifique et notifie l'utilisateur s'il y a la moindre modification.
 */
export async function checkSinglePackageAndNotify(client, pkg, { notify = true } = {}) {
  if (IN_FLIGHT_PACKAGES.has(pkg.id)) {
    return { skipped: true };
  }
  IN_FLIGHT_PACKAGES.add(pkg.id);

  try {
    const result = await refreshPackage(pkg);

    if (result.changes.hasChanges) {
      logger.info(
        "SCHEDULER",
        `Modification détectée sur #${pkg.id} (${pkg.tracking_id}) : ${result.changes.summaryLines.join(" | ")}`
      );
      if (notify) {
        await notifyUserUpdate(client, result.pkg, result.trackingData, result.changes);
      }
      if (result.changes.justDelivered) {
        updateBotPresence(client);
      }
    }

    return result;
  } catch (err) {
    logger.warn("SCHEDULER", `Échec vérification #${pkg.id} (${pkg.tracking_id}): ${err.message}`);
    const latestPkg = getPackageById(pkg.id);
    if (notify && latestPkg && latestPkg.consecutive_errors === 12) {
      await notifyPersistentError(client, latestPkg, err.message);
    }
    return { error: err };
  } finally {
    IN_FLIGHT_PACKAGES.delete(pkg.id);
  }
}

/**
 * Lance un cycle complet de vérification de tous les colis actifs.
 */
export async function runCheckCycle(client) {
  if (cycleRunning) {
    logger.debug("SCHEDULER", "Un cycle est déjà en cours, cycle ignoré.");
    return;
  }
  cycleRunning = true;

  try {
    const packages = getAllActivePackages();
    updateBotPresence(client);

    if (packages.length === 0) {
      logger.debug("SCHEDULER", "Aucun colis actif à vérifier.");
      return;
    }

    logger.info("SCHEDULER", `Vérification de ${packages.length} colis actif(s)...`);

    for (const pkg of packages) {
      await checkSinglePackageAndNotify(client, pkg, { notify: true });
      // Petite pause entre chaque colis pour rester courtois envers les APIs
      await new Promise((r) => setTimeout(r, 2000));
    }

    logger.info("SCHEDULER", "Cycle de vérification terminé.");
  } finally {
    cycleRunning = false;
  }
}

export function startScheduler(client) {
  stopScheduler();
  const intervalMs = config.checkIntervalMinutes * 60 * 1000;
  logger.info("SCHEDULER", `Planificateur démarré (intervalle : ${config.checkIntervalMinutes} min)`);

  updateBotPresence(client);
  initialTimeoutHandle = setTimeout(() => runCheckCycle(client), 15_000);
  intervalHandle = setInterval(() => runCheckCycle(client), intervalMs);
}

export function stopScheduler() {
  if (initialTimeoutHandle) {
    clearTimeout(initialTimeoutHandle);
    initialTimeoutHandle = null;
  }
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}
