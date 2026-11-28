import { ActivityType, EmbedBuilder } from "discord.js";
import { config, getCarrierMeta, getLocalTimeParts, isInQuietHours } from "../config.js";
import {
  consumeDeferredNotifications,
  countAllActivePackages,
  getAllActivePackages,
  getBotState,
  getPackageById,
  markPickupReminderSent,
  markStaleAlerted,
  queueDeferredNotification,
  savePackageLiveMessage,
  setBotState,
} from "../database.js";
import {
  buildCardSafe,
  refreshPackage,
  registerPackageForUser,
  registerPendingPackage,
} from "./packageService.js";
import {
  buildMorningBriefMessage,
  buildPackageMessage,
  buildPickupReminderMessage,
  buildStalePackageMessage,
} from "./messageBuilder.js";
import { dispatchExternalAlerts, syncHomeAssistantSensor } from "./notifications.js";
import { pollImapForPackages } from "./emailWatcher.js";
import { logger } from "../utils/logger.js";

const IN_FLIGHT_PACKAGES = new Set();
const TICK_INTERVAL_MS = 60_000;
const DUE_TOLERANCE_MS = 15_000;
let cycleRunning = false;
let intervalHandle = null;
let initialTimeoutHandle = null;
let lastImapPollMs = 0;
let lastMaintenanceMs = 0;

/**
 * Retourne l'intervalle de vérification (en minutes) adapté au statut courant du colis
 * et à l'horaire (jour J livraison / normal / nuit).
 */
export function getPackageCheckIntervalMinutes(pkg, cfg = config, now = new Date()) {
  if (pkg?.last_category === "out_for_delivery") {
    return Math.max(2, Number(cfg.deliveryCheckIntervalMinutes || 4));
  }
  if (cfg.quietHours && isInQuietHours(cfg.quietHours, now, cfg.timezone)) {
    return Math.max(10, Number(cfg.nightCheckIntervalMinutes || 30));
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

  const intervalMs = getPackageCheckIntervalMinutes(pkg, cfg, new Date(nowMs)) * 60_000;
  return nowMs - lastCheckMs >= intervalMs - DUE_TOLERANCE_MS;
}

function parseSqlOrIsoMs(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`;
  const ms = new Date(normalized).getTime();
  return Number.isNaN(ms) ? null : ms;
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
    // Respect des heures silencieuses la nuit (on diffère les scans nocturnes de tri jusqu'au matin)
    const inQuiet = Boolean(
      config.quietHours && isInQuietHours(config.quietHours, new Date(), config.timezone)
    );
    const bypassQuiet = Boolean(changes?.justDelivered || changes?.enteredOutForDelivery);
    if (inQuiet && !bypassQuiet) {
      const summary =
        changes?.pushHeadline ||
        `📦 **${pkg.name || pkg.tracking_id}** — ${trackingData.status}`;
      queueDeferredNotification(pkg.user_id, pkg.id, summary);
      logger.info("NOTIFY", `Notification différée (heures silencieuses) pour #${pkg.id}`);
      return true;
    }

    const cardBuffer = await buildCardSafe(trackingData, pkg.name, {
      pickupCode: pkg.pickup_code,
    });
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
            await dispatchExternalAlerts({ pkg, trackingData, changes, eventKind: "update" }).catch(() => {});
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

    // Duplication optionnelle dans un salon Discord partagé (ex: #colis familial ou #homelab)
    if (config.discordChannelId) {
      try {
        const ch = await client.channels.fetch(config.discordChannelId);
        if (ch?.isTextBased?.()) {
          const mirrorCard = await buildCardSafe(trackingData, pkg.name, { pickupCode: null });
          const mirrorPayload = buildPackageMessage(
            { ...pkg, pickup_code: null },
            trackingData,
            { mode: "update", changes, cardBuffer: mirrorCard }
          );
          await ch.send(mirrorPayload);
        }
      } catch (chErr) {
        logger.warn("NOTIFY", `Impossible de poster dans le salon DISCORD_CHANNEL_ID: ${chErr.message}`);
      }
    }

    await dispatchExternalAlerts({ pkg, trackingData, changes, eventKind: "update" }).catch(() => {});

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

/**
 * Envoie les notifications qui ont été mises en attente pendant les heures silencieuses.
 */
async function flushDeferredNotifications(client) {
  if (config.quietHours && isInQuietHours(config.quietHours, new Date(), config.timezone)) {
    return;
  }
  const queued = consumeDeferredNotifications();
  if (queued.length === 0) return;

  const byUser = new Map();
  for (const row of queued) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row);
  }

  for (const [userId, items] of byUser.entries()) {
    try {
      const user = await client.users.fetch(userId);
      if (!user) continue;
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle(`🌙 Résumé de la nuit (${items.length} mouvement(s))`)
        .setDescription(items.map((it) => `• ${it.summary}`).join("\n").slice(0, 3900))
        .setTimestamp();
      await user.send({
        content: `🌅 **Fin des heures silencieuses** — ${items.length} mise(s) à jour reçue(s) cette nuit :`,
        embeds: [embed],
      });
    } catch (err) {
      logger.warn("NOTIFY", `Échec envoi résumé nocturne à ${userId}: ${err.message}`);
    }
  }
}

/**
 * Envoie le briefing matinal quotidien (une seule fois par jour à l'heure configurée).
 */
async function maybeSendMorningBriefs(client, activePackages) {
  if (config.morningBriefHour < 0 || activePackages.length === 0) return;
  const { dateKey, hour } = getLocalTimeParts(new Date(), config.timezone);
  if (hour < config.morningBriefHour) return;

  const lastSent = getBotState("last_morning_brief_date");
  if (lastSent === dateKey) return;
  // Éviter d'envoyer le briefing du matin si le bot démarre tard le soir (> heure + 3h)
  if (hour > config.morningBriefHour + 3) {
    setBotState("last_morning_brief_date", dateKey);
    return;
  }

  setBotState("last_morning_brief_date", dateKey);
  const byUser = new Map();
  for (const pkg of activePackages) {
    if (!byUser.has(pkg.user_id)) byUser.set(pkg.user_id, []);
    byUser.get(pkg.user_id).push(pkg);
  }

  for (const [userId, pkgs] of byUser.entries()) {
    try {
      const user = await client.users.fetch(userId);
      if (!user) continue;
      await user.send(buildMorningBriefMessage(pkgs));
      logger.info("BRIEF", `Briefing matinal envoyé à ${userId} (${pkgs.length} colis actif(s))`);
    } catch (err) {
      logger.warn("BRIEF", `Impossible d'envoyer le briefing matinal à ${userId}: ${err.message}`);
    }
  }
}

/**
 * Vérifie les rappels de retrait en point relais (J+3 / J+6) et les colis bloqués sans mouvement.
 */
async function runPeriodicMaintenanceAlerts(client, activePackages, nowMs = Date.now()) {
  if (nowMs - lastMaintenanceMs < 30 * 60_000) return;
  if (config.quietHours && isInQuietHours(config.quietHours, new Date(nowMs), config.timezone)) return;
  lastMaintenanceMs = nowMs;

  const reminderThresholds = config.pickupReminderDays || [];
  const staleDays = config.stalePackageDays || 0;

  for (const pkg of activePackages) {
    // 1. Rappels point relais (J+3 / J+6)
    if (pkg.last_category === "pickup_ready" && reminderThresholds.length > 0) {
      const readyMs = parseSqlOrIsoMs(pkg.pickup_ready_at || pkg.last_event_at || pkg.updated_at);
      if (readyMs) {
        const daysWaiting = Math.floor((nowMs - readyMs) / 86_400_000);
        let sentList = [];
        try {
          sentList = pkg.pickup_reminders_sent ? JSON.parse(pkg.pickup_reminders_sent) : [];
        } catch {
          sentList = [];
        }
        const dueThreshold = reminderThresholds
          .filter((d) => daysWaiting >= d && !sentList.includes(d))
          .pop();
        if (dueThreshold) {
          try {
            const user = await client.users.fetch(pkg.user_id);
            if (user) {
              await user.send(buildPickupReminderMessage(pkg, daysWaiting));
              markPickupReminderSent(pkg.id, dueThreshold);
              await dispatchExternalAlerts({
                pkg,
                eventKind: "pickup_reminder",
                extraText: `Colis disponible en point relais depuis ${daysWaiting} jours (J+${dueThreshold}).`,
              }).catch(() => {});
              logger.info("REMINDER", `Rappel retrait J+${dueThreshold} envoyé pour #${pkg.id}`);
            }
          } catch (err) {
            logger.warn("REMINDER", `Échec rappel retrait #${pkg.id}: ${err.message}`);
          }
        }
      }
    }

    // 2. Alerte colis bloqué (sans mouvement depuis X jours)
    if (
      staleDays > 0 &&
      !pkg.stale_alerted_at &&
      pkg.last_category &&
      !["pending", "pickup_ready", "delivered"].includes(pkg.last_category)
    ) {
      const refMs = parseSqlOrIsoMs(pkg.last_event_at || pkg.created_at);
      if (refMs) {
        const daysWithoutMove = Math.floor((nowMs - refMs) / 86_400_000);
        if (daysWithoutMove >= staleDays) {
          try {
            const user = await client.users.fetch(pkg.user_id);
            if (user) {
              await user.send(buildStalePackageMessage(pkg, daysWithoutMove));
              markStaleAlerted(pkg.id);
              await dispatchExternalAlerts({
                pkg,
                eventKind: "stale",
                extraText: `Aucun nouveau scan depuis ${daysWithoutMove} jours.`,
              }).catch(() => {});
              logger.info("STALE", `Alerte colis bloqué (${daysWithoutMove}j) envoyée pour #${pkg.id}`);
            }
          } catch (err) {
            logger.warn("STALE", `Échec alerte bloqué #${pkg.id}: ${err.message}`);
          }
        }
      }
    }
  }
}

export async function triggerImapSync(client) {
  return pollImapForPackages(client, {
    cfg: config,
    registerFn: registerPackageForUser,
    registerPendingFn: registerPendingPackage,
    buildMsgFn: buildPackageMessage,
    buildCardFn: buildCardSafe,
  });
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
    const nowMs = Date.now();

    // 1. Vider les notifications nocturnes différées dès la fin des heures silencieuses
    await flushDeferredNotifications(client);

    // 2. Synchronisation IMAP (Gmail / Outlook / etc.) si activée
    if (config.imap.enabled && (forceAll || nowMs - lastImapPollMs >= config.imap.checkIntervalMinutes * 60_000)) {
      lastImapPollMs = nowMs;
      await triggerImapSync(client).catch((err) => logger.warn("IMAP", `Erreur cycle IMAP: ${err.message}`));
    }

    const packages = getAllActivePackages();
    updateBotPresence(client);

    if (packages.length === 0) {
      logger.debug("SCHEDULER", "Aucun colis actif à vérifier.");
      return;
    }

    // 3. Briefing matinal + rappels relais J+3/J+6 + alerte colis bloqué
    await maybeSendMorningBriefs(client, packages);
    await runPeriodicMaintenanceAlerts(client, packages, nowMs);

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
    syncHomeAssistantSensor().catch(() => {});
  } finally {
    cycleRunning = false;
  }
}

export function startScheduler(client) {
  stopScheduler();
  const extras = [];
  if (config.quietHours) extras.push(`nuit ${config.quietHours.raw} (${config.nightCheckIntervalMinutes} min)`);
  if (config.morningBriefHour >= 0) extras.push(`briefing ${String(config.morningBriefHour).padStart(2, "0")}h`);
  if (config.imap.enabled) extras.push(`IMAP ${config.imap.host}`);
  if (config.editLiveMessage) extras.push("édition live");
  logger.info(
    "SCHEDULER",
    `Planificateur démarré (normal : ${config.checkIntervalMinutes} min · jour J : ${config.deliveryCheckIntervalMinutes} min${extras.length ? ` · ${extras.join(" · ")}` : ""})`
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
