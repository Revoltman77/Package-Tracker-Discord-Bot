import { createHmac } from "node:crypto";
import {
  buildCarrierLiveMapUrl,
  buildCarrierTrackingUrl,
  buildGoogleMapsDirectionsUrl,
  config,
  getCarrierMeta,
  isInQuietHours,
} from "../config.js";
import { getAllActivePackages } from "../database.js";
import { logger } from "../utils/logger.js";
import { truncate } from "../utils/format.js";

function toFreeMobileLineBreaks(msg) {
  return String(msg || "").replace(/\n/g, "\r");
}

export function signWebhookPayload(rawBody, secret) {
  return `sha256=${createHmac("sha256", String(secret)).update(rawBody, "utf-8").digest("hex")}`;
}

function isDiscordWebhookUrl(url) {
  return /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord\.com|discordapp\.com)\/api\/webhooks\//i.test(
    String(url || "")
  );
}

/**
 * Construit un payload JSON normalisé riche pour Webhooks (n8n, Make, Node-RED, Home Assistant, scripts perso).
 */
export function buildWebhookEventPayload({
  pkg = null,
  trackingData = null,
  changes = null,
  eventKind = "update",
  title = "",
  lines = [],
}) {
  const carrierId = pkg?.carrier || trackingData?.carrier || "unknown";
  const trackingId = pkg?.tracking_id || trackingData?.trackingId || "";
  const carrierMeta = getCarrierMeta(carrierId, pkg?.carrier_label || trackingData?.carrierLabel);
  const pickupPoint = trackingData?.pickupPoint || pkg?.last_pickup_point || null;
  const trackingUrl = trackingId
    ? buildCarrierTrackingUrl(carrierId, trackingId, trackingData?.trackingUrl || pkg?.tracking_url)
    : null;
  const category = trackingData?.category || pkg?.last_category || "in_transit";
  const isFinal = Boolean(trackingData?.isFinal || pkg?.status === "delivered");
  const liveMapUrl =
    category === "out_for_delivery" && !isFinal && trackingId
      ? buildCarrierLiveMapUrl(carrierId, trackingId)
      : null;

  let resolvedEvent = eventKind;
  if (eventKind === "update") {
    if (changes?.justDelivered) resolvedEvent = "delivered";
    else if (changes?.enteredException) resolvedEvent = "exception";
    else if (changes?.enteredOutForDelivery) resolvedEvent = "out_for_delivery";
    else if (category === "pickup_ready") resolvedEvent = "pickup_ready";
  }

  return {
    event: resolvedEvent,
    timestamp: new Date().toISOString(),
    bot: { name: "Package Tracker", version: config.version },
    title,
    message: lines.join("\n"),
    package: {
      id: pkg?.id ?? null,
      trackingId,
      name: pkg?.name || null,
      carrier: carrierId,
      carrierLabel: carrierMeta.name,
      status: trackingData?.status || pkg?.last_status || "",
      category,
      stepId: trackingData?.stepId ?? pkg?.last_step_id ?? 1,
      stepTotal: trackingData?.stepTotal ?? pkg?.last_step_total ?? 5,
      isFinal,
      estimatedDelivery: trackingData?.estimatedDelivery || pkg?.last_estimated_delivery || null,
      pickupPoint,
      pickupCode: pkg?.pickup_code || null,
      deliverySlot: trackingData?.meta?.deliverySlot || null,
      deliveryType: trackingData?.meta?.deliveryType || null,
      trackingUrl,
      liveMapUrl,
      mapsUrl: pickupPoint ? buildGoogleMapsDirectionsUrl(pickupPoint) : null,
    },
    changes: changes
      ? {
          summaryLines: changes.summaryLines || [],
          justDelivered: Boolean(changes.justDelivered),
          enteredOutForDelivery: Boolean(changes.enteredOutForDelivery),
          enteredException: Boolean(changes.enteredException),
          newEventsCount: changes.newEvents?.length || 0,
        }
      : null,
    latestEvent: trackingData?.events?.[0] || null,
  };
}

/**
 * Envoie un SMS via l'API officielle Free Mobile à tous les destinataires configurés.
 */
export async function sendFreeMobileSms(message, { cfg = config, ignoreQuietHours = false, fetchFn = fetch } = {}) {
  const recipients = cfg.notifications?.freeMobileRecipients || [];
  if (recipients.length === 0) {
    return { ok: false, skipped: true, reason: "Aucun compte Free Mobile configuré" };
  }

  if (!ignoreQuietHours && cfg.quietHours && isInQuietHours(cfg.quietHours, new Date(), cfg.timezone)) {
    return { ok: false, skipped: true, reason: `Heures silencieuses (${cfg.quietHours.raw})` };
  }

  const safeMsg = truncate(message, 980);
  const encoded = toFreeMobileLineBreaks(safeMsg);
  const results = [];

  for (const r of recipients) {
    const t0 = Date.now();
    try {
      const url = new URL("https://smsapi.free-mobile.fr/sendmsg");
      url.searchParams.append("user", r.user);
      url.searchParams.append("pass", r.pass);
      url.searchParams.append("msg", encoded);

      const res = await fetchFn(url.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(10_000),
      });
      const latencyMs = Date.now() - t0;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      logger.info("SMS", `SMS Free Mobile envoyé [${r.name}] (${safeMsg.length} car., ${latencyMs}ms)`);
      results.push({ name: r.name, ok: true, status: res.status, latencyMs });
    } catch (err) {
      const latencyMs = Date.now() - t0;
      logger.warn("SMS", `Échec envoi SMS Free [${r.name}]: ${err.message}`);
      results.push({ name: r.name, ok: false, error: err.message, latencyMs });
    }
  }

  return { ok: results.every((x) => x.ok), skipped: false, results };
}

/**
 * Envoie une notification push UTF-8 via ntfy.sh (ou serveur ntfy auto-hébergé).
 */
export async function sendNtfyPush(
  { title, message, priority = 3, tags = ["package"], clickUrl = null, actions = [] },
  { cfg = config, ignoreQuietHours = false, fetchFn = fetch } = {}
) {
  const topic = cfg.notifications?.ntfyTopic;
  if (!topic) {
    return { ok: false, skipped: true, reason: "Aucun topic ntfy configuré" };
  }

  if (!ignoreQuietHours && cfg.quietHours && isInQuietHours(cfg.quietHours, new Date(), cfg.timezone)) {
    return { ok: false, skipped: true, reason: `Heures silencieuses (${cfg.quietHours.raw})` };
  }

  const t0 = Date.now();
  try {
    const payload = {
      topic,
      title: truncate(title, 180),
      message: truncate(message, 1500),
      priority,
      tags,
    };
    if (clickUrl) payload.click = clickUrl;
    if (actions.length > 0) payload.actions = actions;

    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (cfg.notifications.ntfyToken) {
      headers.Authorization = `Bearer ${cfg.notifications.ntfyToken}`;
    }

    const res = await fetchFn(cfg.notifications.ntfyServer || "https://ntfy.sh", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    const latencyMs = Date.now() - t0;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info("NTFY", `Push envoyé sur topic "${topic}" (${latencyMs}ms) : ${title}`);
    return { ok: true, skipped: false, status: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    logger.warn("NTFY", `Échec envoi ntfy : ${err.message}`);
    return { ok: false, skipped: false, error: err.message, latencyMs };
  }
}

/**
 * Envoie un événement vers un ou plusieurs webhooks (Discord auto-formaté ou JSON signé HMAC-SHA256 pour n8n / Home Assistant / Homelab).
 */
export async function sendWebhookAlert(
  eventPayload,
  { cfg = config, fetchFn = fetch } = {}
) {
  const urls = cfg.notifications?.webhookUrls || [];
  if (urls.length === 0) {
    return { ok: false, skipped: true, reason: "Aucun WEBHOOK_URL configuré" };
  }

  const secret = cfg.notifications?.webhookSecret || "";
  const results = [];

  for (const url of urls) {
    const t0 = Date.now();
    try {
      let body;
      const headers = { "Content-Type": "application/json; charset=utf-8" };

      if (isDiscordWebhookUrl(url)) {
        const p = eventPayload.package || {};
        const color =
          eventPayload.event === "delivered"
            ? 0x22c55e
            : eventPayload.event === "exception"
              ? 0xef4444
              : eventPayload.event === "pickup_ready"
                ? 0xa855f7
                : eventPayload.event === "out_for_delivery"
                  ? 0x38bdf8
                  : 0x5865f2;
        const fields = [];
        if (p.pickupPoint) fields.push({ name: "📍 Point relais", value: truncate(p.pickupPoint, 250), inline: false });
        if (p.pickupCode) fields.push({ name: "🔑 Code retrait", value: `\`${p.pickupCode}\``, inline: true });
        if (p.deliverySlot) fields.push({ name: "🕒 Créneau", value: p.deliverySlot, inline: true });
        if (p.liveMapUrl) fields.push({ name: "🗺️ Carte live", value: `[Localiser le camion](${p.liveMapUrl})`, inline: true });

        body = JSON.stringify({
          username: "Package Tracker",
          embeds: [
            {
              title: truncate(eventPayload.title || p.trackingId || "Mise à jour colis", 250),
              url: p.trackingUrl || undefined,
              description: truncate(eventPayload.message || p.status || "", 2000),
              color,
              fields,
              footer: { text: `${p.carrierLabel || "Transporteur"} · ${p.trackingId || ""}`.trim() },
              timestamp: eventPayload.timestamp,
            },
          ],
        });
      } else {
        body = JSON.stringify(eventPayload);
        headers["X-PackageTracker-Event"] = eventPayload.event || "update";
        if (secret) {
          headers["X-PackageTracker-Signature"] = signWebhookPayload(body, secret);
        }
      }

      const res = await fetchFn(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(10_000),
      });
      const latencyMs = Date.now() - t0;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      logger.info("WEBHOOK", `Webhook envoyé (${eventPayload.event}, HTTP ${res.status}, ${latencyMs}ms)`);
      results.push({ url: truncate(url, 60), ok: true, status: res.status, latencyMs });
    } catch (err) {
      const latencyMs = Date.now() - t0;
      logger.warn("WEBHOOK", `Échec webhook : ${err.message}`);
      results.push({ url: truncate(url, 60), ok: false, error: err.message, latencyMs });
    }
  }

  return { ok: results.every((r) => r.ok), skipped: false, results };
}

/**
 * Synchronise automatiquement l'entité capteur Home Assistant (ex: sensor.package_tracker)
 * sans aucune configuration YAML requise côté Home Assistant !
 */
export async function syncHomeAssistantSensor({ cfg = config, fetchFn = fetch, activePackages = null } = {}) {
  const ha = cfg.notifications?.homeAssistant;
  if (!ha?.url || !ha?.token) {
    return { ok: false, skipped: true, reason: "Home Assistant non configuré" };
  }

  const t0 = Date.now();
  try {
    const packages = activePackages || getAllActivePackages();
    const outForDelivery = packages.filter((p) => p.last_category === "out_for_delivery");
    const pickupReady = packages.filter((p) => p.last_category === "pickup_ready");
    const exceptions = packages.filter((p) => p.last_category === "exception");

    const entityId = ha.entityId || "sensor.package_tracker";
    const body = JSON.stringify({
      state: String(packages.length),
      attributes: {
        friendly_name: "Colis suivis (Package Tracker)",
        icon: outForDelivery.length > 0 ? "mdi:truck-delivery" : pickupReady.length > 0 ? "mdi:package-variant-closed-check" : "mdi:package-variant",
        unit_of_measurement: "colis",
        active_count: packages.length,
        out_for_delivery_count: outForDelivery.length,
        pickup_ready_count: pickupReady.length,
        exception_count: exceptions.length,
        out_for_delivery: outForDelivery.map((p) => ({
          id: p.id,
          name: p.name || p.tracking_id,
          tracking_id: p.tracking_id,
          carrier: p.carrier_label || p.carrier,
          status: p.last_status,
          pickup_code: p.pickup_code || null,
        })),
        pickup_ready: pickupReady.map((p) => ({
          id: p.id,
          name: p.name || p.tracking_id,
          tracking_id: p.tracking_id,
          carrier: p.carrier_label || p.carrier,
          pickup_point: p.last_pickup_point || null,
          pickup_code: p.pickup_code || null,
        })),
        updated_at: new Date().toISOString(),
      },
    });

    const res = await fetchFn(`${ha.url}/api/states/${encodeURIComponent(entityId)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ha.token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });

    const latencyMs = Date.now() - t0;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.debug("HOME_ASSISTANT", `Capteur ${entityId} mis à jour (${packages.length} actif(s), ${latencyMs}ms)`);
    return { ok: true, skipped: false, status: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    logger.warn("HOME_ASSISTANT", `Échec sync capteur HA : ${err.message}`);
    return { ok: false, skipped: false, error: err.message, latencyMs };
  }
}

/**
 * Émet un événement natif Home Assistant (`package_tracker_update`) + appelle optionnellement un service `notify.*`.
 */
export async function sendHomeAssistantEvent(eventPayload, { cfg = config, fetchFn = fetch } = {}) {
  const ha = cfg.notifications?.homeAssistant;
  if (!ha?.url || !ha?.token) {
    return { ok: false, skipped: true, reason: "Home Assistant non configuré" };
  }

  const headers = {
    Authorization: `Bearer ${ha.token}`,
    "Content-Type": "application/json; charset=utf-8",
  };

  const t0 = Date.now();
  try {
    // 1. Événement natif `package_tracker_update` (pour les automatisations HA : TTS, LED, notifications...)
    const evtRes = await fetchFn(`${ha.url}/api/events/package_tracker_update`, {
      method: "POST",
      headers,
      body: JSON.stringify(eventPayload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!evtRes.ok) throw new Error(`Event HTTP ${evtRes.status}`);

    // 2. Service notify optionnel (ex: "notify.mobile_app_mon_tel" ou "mobile_app_mon_tel")
    let notifyStatus = null;
    if (ha.notifyService) {
      const cleaned = ha.notifyService.replace(/^notify\./i, "");
      const nRes = await fetchFn(`${ha.url}/api/services/notify/${encodeURIComponent(cleaned)}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: truncate(eventPayload.title || "Package Tracker", 180),
          message: truncate(eventPayload.message || eventPayload.package?.status || "", 1000),
          data: {
            url: eventPayload.package?.liveMapUrl || eventPayload.package?.trackingUrl || undefined,
            clickAction: eventPayload.package?.liveMapUrl || eventPayload.package?.trackingUrl || undefined,
            tag: eventPayload.package?.trackingId ? `pkg-${eventPayload.package.trackingId}` : undefined,
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      notifyStatus = nRes.status;
    }

    const latencyMs = Date.now() - t0;
    logger.info("HOME_ASSISTANT", `Événement package_tracker_update envoyé (${eventPayload.event}, ${latencyMs}ms)`);
    return { ok: true, skipped: false, status: evtRes.status, notifyStatus, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    logger.warn("HOME_ASSISTANT", `Échec événement HA : ${err.message}`);
    return { ok: false, skipped: false, error: err.message, latencyMs };
  }
}

/**
 * Dispatch centralisé vers tous les canaux externes configurés :
 * SMS Free Mobile, ntfy.sh, Webhooks (Discord/n8n/Make/HA) et Home Assistant natif.
 */
export async function dispatchExternalAlerts(
  { pkg, trackingData, changes = null, eventKind = "update", extraText = null },
  { cfg = config, fetchFn = fetch } = {}
) {
  const hasSms = (cfg.notifications?.freeMobileRecipients?.length || 0) > 0;
  const hasNtfy = Boolean(cfg.notifications?.ntfyTopic);
  const hasWebhook = (cfg.notifications?.webhookUrls?.length || 0) > 0;
  const hasHa = Boolean(cfg.notifications?.homeAssistant?.url && cfg.notifications?.homeAssistant?.token);

  if (!hasSms && !hasNtfy && !hasWebhook && !hasHa) return { skipped: true };

  const isCritical =
    eventKind === "pickup_reminder" ||
    eventKind === "stale" ||
    Boolean(changes?.justDelivered) ||
    Boolean(changes?.enteredException) ||
    Boolean(changes?.enteredOutForDelivery) ||
    trackingData?.category === "pickup_ready";

  const carrierMeta = getCarrierMeta(
    pkg?.carrier || trackingData?.carrier,
    pkg?.carrier_label || trackingData?.carrierLabel
  );
  const label = pkg?.name
    ? `${pkg.name} (${pkg.tracking_id})`
    : pkg?.tracking_id || trackingData?.trackingId || "Colis";

  let title = `📦 ${carrierMeta.name} — ${pkg?.name || pkg?.tracking_id || "Colis"}`;
  let priority = 3;
  let tags = ["package"];
  const lines = [];

  if (eventKind === "pickup_reminder") {
    title = `🏪 Rappel retrait — ${pkg?.name || pkg?.tracking_id}`;
    priority = 4;
    tags = ["convenience_store", "alarm_clock"];
    lines.push(extraText || "Ton colis t'attend en point relais.");
  } else if (eventKind === "stale") {
    title = `⏳ Colis bloqué — ${pkg?.name || pkg?.tracking_id}`;
    priority = 3;
    tags = ["hourglass", "warning"];
    lines.push(extraText || "Aucun mouvement récent sur ce colis.");
  } else if (changes?.justDelivered) {
    title = `✅ Livré — ${pkg?.name || pkg?.tracking_id}`;
    priority = 4;
    tags = ["white_check_mark", "package"];
    lines.push(trackingData?.status || "Colis livré !");
  } else if (changes?.enteredException) {
    title = `⚠️ Incident — ${pkg?.name || pkg?.tracking_id}`;
    priority = 5;
    tags = ["warning", "rotating_light"];
    lines.push(trackingData?.status || "Incident détecté sur ton colis.");
  } else if (changes?.enteredOutForDelivery) {
    title = `🚚 Livraison aujourd'hui — ${pkg?.name || pkg?.tracking_id}`;
    priority = 4;
    tags = ["truck", "package"];
    lines.push(trackingData?.status || "Colis en cours de livraison par le livreur.");
  } else if (trackingData?.category === "pickup_ready") {
    title = `🏪 Disponible en relais — ${pkg?.name || pkg?.tracking_id}`;
    priority = 4;
    tags = ["convenience_store", "package"];
    lines.push(trackingData?.status || "Colis disponible au point de retrait.");
  } else {
    lines.push(trackingData?.status || "Nouvelle mise à jour de suivi.");
  }

  if (trackingData?.pickupPoint || pkg?.last_pickup_point) {
    lines.push(`Lieu : ${trackingData?.pickupPoint || pkg?.last_pickup_point}`);
  }
  if (pkg?.pickup_code) {
    lines.push(`Code retrait : ${pkg.pickup_code}`);
  }
  if (trackingData?.meta?.deliverySlot) {
    lines.push(`Créneau : ${trackingData.meta.deliverySlot}`);
  }

  const eventPayload = buildWebhookEventPayload({
    pkg,
    trackingData,
    changes,
    eventKind,
    title,
    lines,
  });

  // Webhooks & Home Assistant reçoivent TOUTES les mises à jour (idéal pour automatisations / dashboards),
  // tandis que SMS & ntfy respectent EXTERNAL_ALERTS_CRITICAL_ONLY pour éviter le spam sur le téléphone.
  const sendPushChannels = !cfg.notifications?.criticalOnly || isCritical;
  const smsText = `[${carrierMeta.name}] ${label}\n${lines.join("\n")}`;
  const clickUrl = eventPayload.package.liveMapUrl || eventPayload.package.trackingUrl || null;
  const actions = clickUrl ? [{ action: "view", label: "Suivre en ligne", url: clickUrl }] : [];

  const [smsRes, ntfyRes, webhookRes, haRes] = await Promise.all([
    hasSms && sendPushChannels ? sendFreeMobileSms(smsText, { cfg, fetchFn }) : Promise.resolve({ skipped: true }),
    hasNtfy && sendPushChannels
      ? sendNtfyPush({ title, message: lines.join("\n"), priority, tags, clickUrl, actions }, { cfg, fetchFn })
      : Promise.resolve({ skipped: true }),
    hasWebhook ? sendWebhookAlert(eventPayload, { cfg, fetchFn }) : Promise.resolve({ skipped: true }),
    hasHa
      ? Promise.all([
          sendHomeAssistantEvent(eventPayload, { cfg, fetchFn }),
          syncHomeAssistantSensor({ cfg, fetchFn }),
        ]).then(([evt, sensor]) => ({ ok: evt.ok && sensor.ok, skipped: false, evt, sensor }))
      : Promise.resolve({ skipped: true }),
  ]);

  return { skipped: false, sms: smsRes, ntfy: ntfyRes, webhook: webhookRes, homeAssistant: haRes };
}

/**
 * Teste les canaux externes configurés (commande /suivi tester ou MP "tester").
 */
export async function testExternalChannels(target = "all", { cfg = config, fetchFn = fetch } = {}) {
  const testPayload = buildWebhookEventPayload({
    pkg: {
      id: 0,
      tracking_id: "TEST123456789FR",
      name: "Colis de test",
      carrier: "chronopost",
      carrier_label: "Chronopost",
      last_status: "Test de connexion Package Tracker",
      last_category: "out_for_delivery",
      pickup_code: "1234",
    },
    eventKind: "test",
    title: "🧪 Test Package Tracker",
    lines: ["La connexion de notification fonctionne correctement !"],
  });

  const results = {};
  if (target === "all" || target === "sms") {
    results.sms = await sendFreeMobileSms(
      "🧪 Test Package Tracker\nLes alertes SMS Free Mobile fonctionnent correctement !",
      { cfg, ignoreQuietHours: true, fetchFn }
    );
  }
  if (target === "all" || target === "ntfy") {
    results.ntfy = await sendNtfyPush(
      {
        title: "🧪 Test Package Tracker",
        message: "Les notifications push ntfy.sh fonctionnent correctement !",
        priority: 3,
        tags: ["white_check_mark", "package"],
      },
      { cfg, ignoreQuietHours: true, fetchFn }
    );
  }
  if (target === "all" || target === "webhook") {
    results.webhook = await sendWebhookAlert(testPayload, { cfg, fetchFn });
  }
  if (target === "all" || target === "homeassistant") {
    const evt = await sendHomeAssistantEvent(testPayload, { cfg, fetchFn });
    const sensor = await syncHomeAssistantSensor({ cfg, fetchFn });
    results.homeAssistant = evt.skipped
      ? evt
      : { ok: evt.ok && sensor.ok, skipped: false, status: evt.status, latencyMs: evt.latencyMs, error: evt.error || sensor.error };
  }
  return results;
}
