import { ActivityType } from "discord.js";
import { config, getCarrierMeta } from "../config.js";
import {
  countAllActivePackages,
  getAllActivePackages,
  getPackageById,
  savePackageLiveMessage,
} from "../database.js";
import { buildCardSafe, refreshPackage } from "./packageService.js";
import { buildPackageMessage } from "./messageBuilder.js";
import { logger } from "../utils/logger.js";

const IN_FLIGHT_PACKAGES = new Set();
const TICK_INTERVAL_MS = 60_000;
const DUE_TOLERANCE_MS = 15_000;
let cycleRunning = false;
let intervalHandle = null;
let initialTimeoutHandle = null;

/**
 * Retourne l'intervalle de vérification (en minutes) adapté au statut courant du colis :
 * accéléré le jour de livraison (out_for_delivery), normal le reste du temps.
 */
export function getPackageCheckIntervalMinutes(pkg, cfg = config) {
  if (pkg?.last_category === "out_for_delivery") {
    return Math.max(2, Number(cfg.deliveryCheckIntervalMinutes || 4));
  }
  return Math.max(2, Number(cfg.checkIntervalMinutes || 10));
}

/**
 * Détermine si un colis doit être interrogé maintenant en fonction de sa dernière vérification.
 */
export function isPackageDueForCheck(pkg, nowMs = Date.now(), cfg = config) {
  if (!pkg?.last_check) return true;
  const raw = String(pkg.last_check).trim();
  const iso = raw.includes("T") ? raw : raw.replace(" ", "T");
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`;
  const lastCheckMs = new Date(normalized).getTime();
  if (Number.isNaN(lastCheckMs)) return true;

  const intervalMs = getPackageCheckIntervalMinutes(pkg, cfg) * 60_000;
  return nowMs - lastCheckMs >= intervalMs - DUE_TOLERANCE_MS;
}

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
 * Envoie (ou édite sur place si EDIT_LIVE_MESSAGE=true sur changement mineur) la notification MP.
 * Les événements critiques (en cours de livraison, point relais, incident, livré) envoient toujours
 * un nouveau MP afin de déclencher une notification push Discord.
 */
export async function notifyUserUpdate(client, pkg, trackingData, changes) {
  try {
    const cardBuffer = await buildCardSafe(trackingData, pkg.name);
    const payload = buildPackageMessage(pkg, trackingData, {
      mode: "update",
      changes,
      cardBuffer,
    });

    const isCriticalAlert = Boolean(
      changes?.justDelivered ||
        changes?.enteredException ||
        changes?.enteredOutForDelivery ||
        trackingData?.category === "pickup_ready"
    );

    if (config.editLiveMessage && !isCriticalAlert && pkg.live_channel_id && pkg.live_message_id) {
      try {
        const channel = await client.channels.fetch(pkg.live_channel_id);
        if (channel?.isTextBased?.()) {
          const existingMsg = await channel.messages.fetch(pkg.live_message_id);
          if (existingMsg?.editable) {
            await existingMsg.edit({
              content: payload.content ?? null,
              embeds: payload.embeds,
              files: payload.files,
              components: payload.components,
            });
            logger.info(
              "NOTIFY",
              `Message live édité pour #${pkg.id} (${pkg.tracking_id}) — ${changes.summaryLines.length} changement(s)`
            );
            return true;
          }
        }
      } catch (editErr) {
        logger.debug("NOTIFY", `Impossible d'éditer le message live #${pkg.id}, envoi d'un nouveau MP (${editErr.message})`);
      }
    }

    const user = await client.users.fetch(pkg.user_id);
    if (!user) return false;

    const sent = await user.send(payload);
    if (sent?.id && sent?.channelId) {
      savePackageLiveMessage(pkg.id, sent.channelId, sent.id);
    }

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
 * Lance un cycle de vérification des colis actifs arrivés à échéance (ou de tous si forceAll=true).
 */
export async function runCheckCycle(client, { forceAll = false } = {}) {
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

    const nowMs = Date.now();
    const duePackages = forceAll
      ? packages
      : packages.filter((pkg) => isPackageDueForCheck(pkg, nowMs));

    if (duePackages.length === 0) {
      return;
    }

    const fastCount = duePackages.filter((p) => p.last_category === "out_for_delivery").length;
    logger.info(
      "SCHEDULER",
      `Vérification de ${duePackages.length}/${packages.length} colis actif(s)${fastCount > 0 ? ` (dont ${fastCount} en cours de livraison)` : ""}...`
    );

    for (const pkg of duePackages) {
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
  logger.info(
    "SCHEDULER",
    `Planificateur démarré (normal : ${config.checkIntervalMinutes} min · jour de livraison : ${config.deliveryCheckIntervalMinutes} min${config.editLiveMessage ? " · édition live activée" : ""})`
  );

  updateBotPresence(client);
  initialTimeoutHandle = setTimeout(() => runCheckCycle(client, { forceAll: true }), 15_000);
  intervalHandle = setInterval(() => runCheckCycle(client, { forceAll: false }), TICK_INTERVAL_MS);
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
