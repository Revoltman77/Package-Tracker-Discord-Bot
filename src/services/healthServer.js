import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { EmbedBuilder } from "discord.js";
import { config, getCarrierMeta, isInQuietHours } from "../config.js";
import {
  getAllActivePackages,
  getAllPackagesWithTimeline,
  getDbStats,
  getEvents,
  getPackageById,
  savePackageLiveMessage,
} from "../database.js";
import { CATEGORY_META } from "../trackers/types.js";
import { escapeXml, truncate } from "../utils/format.js";
import { computeUserStats } from "./statsService.js";
import { registerPackageForUser, registerPendingPackage } from "./packageService.js";
import { buildPackageMessage } from "./messageBuilder.js";
import { syncHomeAssistantSensor } from "./notifications.js";
import { logger } from "../utils/logger.js";

const BOOT_TIME = Date.now();
let serverInstance = null;

function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}j ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 Ko";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function isAuthorized(req, urlObj, required = false, cfg = config) {
  const token = cfg.apiToken;
  if (!token) return !required;
  const authHeader = String(req.headers?.authorization || "");
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const queryToken = urlObj.searchParams.get("token") || "";
  const candidate = bearer || queryToken;
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Payload trop volumineux"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf-8").trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("JSON invalide"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Génère un badge SVG dynamique (style shields.io) intégrable dans Homepage, Homarr, Dashy, Home Assistant ou GitHub.
 */
export function renderStatusBadgeSvg(label, value, colorHex = "#5865F2") {
  const safeLabel = escapeXml(truncate(label, 32));
  const safeValue = escapeXml(truncate(value, 32));
  const labelW = Math.max(54, Math.round(safeLabel.length * 6.8 + 18));
  const valueW = Math.max(46, Math.round(safeValue.length * 6.8 + 18));
  const totalW = labelW + valueW;
  const h = 22;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${h}" viewBox="0 0 ${totalW} ${h}" role="img" aria-label="${safeLabel}: ${safeValue}">
  <clipPath id="r"><rect width="${totalW}" height="${h}" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="${h}" fill="#2B2D31"/>
    <rect x="${labelW}" width="${valueW}" height="${h}" fill="${colorHex}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${(labelW / 2).toFixed(1)}" y="15">${safeLabel}</text>
    <text x="${(labelW + valueW / 2).toFixed(1)}" y="15" font-weight="700">${safeValue}</text>
  </g>
</svg>`;
}

/**
 * Construit le résumé plat idéal pour un capteur REST Home Assistant (`sensor.package_tracker`) ou dashboard Homelab.
 */
export function buildHomelabSummaryPayload(packages = null) {
  const active = packages || getAllActivePackages();
  const dbStats = getDbStats();
  const serialize = (p) => ({
    id: p.id,
    tracking_id: p.tracking_id,
    name: p.name || p.tracking_id,
    carrier: p.carrier,
    carrier_label: p.carrier_label || getCarrierMeta(p.carrier).name,
    status: p.last_status || "En attente",
    category: p.last_category || "in_transit",
    step_id: p.last_step_id || 1,
    step_total: p.last_step_total || 5,
    estimated_delivery: p.last_estimated_delivery || null,
    pickup_point: p.last_pickup_point || null,
    pickup_code: p.pickup_code || null,
    tracking_url: p.tracking_url || null,
    last_check: p.last_check || null,
    updated_at: p.updated_at || null,
  });

  const outForDelivery = active.filter((p) => p.last_category === "out_for_delivery");
  const pickupReady = active.filter((p) => p.last_category === "pickup_ready");
  const exceptions = active.filter((p) => p.last_category === "exception");
  const inTransit = active.filter(
    (p) => !["out_for_delivery", "pickup_ready", "exception"].includes(p.last_category)
  );

  return {
    version: config.version,
    active_count: active.length,
    out_for_delivery_count: outForDelivery.length,
    pickup_ready_count: pickupReady.length,
    in_transit_count: inTransit.length,
    exception_count: exceptions.length,
    delivered_total: dbStats.delivered,
    out_for_delivery: outForDelivery.map(serialize),
    pickup_ready: pickupReady.map(serialize),
    exceptions: exceptions.map(serialize),
    packages: active.map(serialize),
    updated_at: new Date().toISOString(),
  };
}

export function getHealthSnapshot(client = null) {
  const dbStats = getDbStats();
  const uptimeSeconds = Math.floor((Date.now() - BOOT_TIME) / 1000);
  return {
    ok: true,
    version: config.version,
    uptimeSeconds,
    uptimeHuman: formatUptime(uptimeSeconds),
    discordReady: Boolean(client?.isReady?.()),
    discordPingMs: client?.ws?.ping ?? null,
    quietHoursActive: Boolean(config.quietHours && isInQuietHours(config.quietHours, new Date(), config.timezone)),
    imapEnabled: config.imap.enabled,
    smsEnabled: config.notifications.freeMobileRecipients.length > 0,
    ntfyEnabled: Boolean(config.notifications.ntfyTopic),
    webhookEnabled: config.notifications.webhookUrls.length > 0,
    homeAssistantEnabled: Boolean(
      config.notifications.homeAssistant.url && config.notifications.homeAssistant.token
    ),
    db: dbStats,
  };
}

export function buildHealthEmbed(client = null) {
  const snap = getHealthSnapshot(client);
  const channels = ["💬 Discord MP"];
  if (config.discordChannelId) channels.push("📢 Salon Discord");
  if (snap.smsEnabled) channels.push(`📱 SMS Free (${config.notifications.freeMobileRecipients.length})`);
  if (snap.ntfyEnabled) channels.push(`🔔 ntfy (${config.notifications.ntfyTopic})`);
  if (snap.webhookEnabled) channels.push(`🔗 Webhook (${config.notifications.webhookUrls.length})`);
  if (snap.homeAssistantEnabled) channels.push("🏠 Home Assistant");

  const quietText = config.quietHours
    ? `${config.quietHours.raw}${snap.quietHoursActive ? " *(actif maintenant)*" : ""}`
    : "Désactivé";
  const briefText = config.morningBriefHour >= 0 ? `${String(config.morningBriefHour).padStart(2, "0")}:00` : "Désactivé";
  const imapText = config.imap.enabled
    ? `✅ Actif (${config.imap.host} · dossier \`${config.imap.mailbox}\`, toutes les ${config.imap.checkIntervalMinutes} min)`
    : "Désactivé";

  return new EmbedBuilder()
    .setColor(snap.discordReady ? 0x22c55e : 0xf59e0b)
    .setTitle(`🩺 Santé — Package Tracker v${snap.version}`)
    .addFields(
      {
        name: "⏱️ Système",
        value: [
          `Uptime : **${snap.uptimeHuman}**`,
          `Ping Discord : **${snap.discordPingMs !== null ? `${snap.discordPingMs} ms` : "—"}**`,
          `SQLite : **${formatBytes(snap.db.dbSizeBytes)}** (${snap.db.eventsCount} événements · ${snap.db.geoCacheCount} villes en cache)`,
        ].join("\n"),
        inline: false,
      },
      {
        name: "📦 Colis en base",
        value: [
          `Actifs : **${snap.db.active}** (🚚 ${snap.db.outForDelivery} en livraison · 🏪 ${snap.db.pickupReady} en relais)`,
          `Livrés : **${snap.db.delivered}** · Archivés : **${snap.db.archived}**`,
          snap.db.errored > 0 ? `⚠️ En erreur temporaire : **${snap.db.errored}**` : "✅ Aucune erreur transporteur active",
        ].join("\n"),
        inline: false,
      },
      {
        name: "⚙️ Automatisation, Homelab & canaux",
        value: [
          `Polling : **${config.checkIntervalMinutes} min** normal · **${config.deliveryCheckIntervalMinutes} min** jour J · **${config.nightCheckIntervalMinutes} min** nuit`,
          `Heures silencieuses : **${quietText}** · Briefing matinal : **${briefText}**`,
          `Rappels relais : **${config.pickupReminderDays.length > 0 ? config.pickupReminderDays.map((d) => `J+${d}`).join(", ") : "Off"}** · Alerte bloqué : **${config.stalePackageDays > 0 ? `${config.stalePackageDays}j` : "Off"}**`,
          `Canaux : ${channels.join(" · ")}`,
          `Import e-mail IMAP : ${imapText}`,
          config.healthPort > 0
            ? `API Homelab & Badges : \`http://:${config.healthPort}\` (\`/health\`, \`/api/summary\`, \`/api/packages\`, \`/badge/active.svg\`)`
            : "API Homelab : désactivée (`HEALTH_PORT=0`)",
        ].join("\n"),
        inline: false,
      }
    )
    .setTimestamp();
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

/**
 * Démarre le serveur HTTP natif Homelab / Home Assistant si HEALTH_PORT > 0 :
 *  - GET  /health               (public — Uptime Kuma / Dokploy)
 *  - GET  /api/summary          (Home Assistant REST sensor / Homelab dashboards)
 *  - GET  /api/packages         (liste active ou ?status=all|delivered)
 *  - GET  /api/packages/:id     (détail + événements)
 *  - GET  /api/stats            (statistiques & délais transporteurs)
 *  - POST /api/packages         (ajouter un colis depuis HA / Raccourcis iOS / n8n — requiert API_TOKEN)
 *  - GET  /badge/active.svg     (badge SVG dynamique)
 *  - GET  /badge/:tracking.svg  (badge SVG pour un colis précis)
 */
export function startHealthServer(client) {
  if (!config.healthPort || config.healthPort <= 0) return null;
  stopHealthServer();

  serverInstance = createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const path = urlObj.pathname;

      // 1. Healthcheck public
      if (req.method === "GET" && (path === "/health" || path === "/")) {
        return sendJson(res, 200, getHealthSnapshot(client));
      }

      // 2. Badges SVG dynamiques publics (Homepage, Homarr, Dashy, Home Assistant)
      if (req.method === "GET" && path === "/badge/active.svg") {
        const stats = getDbStats();
        const color =
          stats.outForDelivery > 0
            ? "#38BDF8"
            : stats.pickupReady > 0
              ? "#A855F7"
              : stats.active > 0
                ? "#5865F2"
                : "#22C55E";
        const val =
          stats.outForDelivery > 0
            ? `${stats.active} (${stats.outForDelivery} jour J)`
            : `${stats.active} actif${stats.active > 1 ? "s" : ""}`;
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-cache, max-age=60",
        });
        res.end(renderStatusBadgeSvg("Colis suivis", val, color));
        return;
      }

      const badgeMatch = req.method === "GET" && path.match(/^\/badge\/([^/]+)\.svg$/i);
      if (badgeMatch) {
        const key = decodeURIComponent(badgeMatch[1]).toUpperCase();
        const all = getAllPackagesWithTimeline(null);
        const pkg = all.find((p) => String(p.id) === key || String(p.tracking_id).toUpperCase() === key);
        if (!pkg) {
          res.writeHead(404, { "Content-Type": "image/svg+xml; charset=utf-8" });
          res.end(renderStatusBadgeSvg("Colis", "Introuvable", "#64748B"));
          return;
        }
        const cat = CATEGORY_META[pkg.last_category] || CATEGORY_META.in_transit;
        const label = pkg.name || pkg.carrier_label || pkg.tracking_id;
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-cache, max-age=60",
        });
        res.end(renderStatusBadgeSvg(label, cat.labelFr, cat.colorHex));
        return;
      }

      // 3. Endpoints JSON Homelab / Home Assistant
      if (path.startsWith("/api/")) {
        const requireStrictAuth = req.method !== "GET";
        if (!isAuthorized(req, urlObj, requireStrictAuth)) {
          return sendJson(res, 401, {
            error: requireStrictAuth && !config.apiToken ? "API_TOKEN requis pour les écritures HTTP" : "Non autorisé",
          });
        }

        if (req.method === "GET" && path === "/api/summary") {
          return sendJson(res, 200, buildHomelabSummaryPayload());
        }

        if (req.method === "GET" && path === "/api/stats") {
          return sendJson(res, 200, computeUserStats(null));
        }

        if (req.method === "GET" && path === "/api/packages") {
          const statusFilter = (urlObj.searchParams.get("status") || "active").toLowerCase();
          const rows =
            statusFilter === "active"
              ? getAllActivePackages()
              : getAllPackagesWithTimeline(null).filter((p) => statusFilter === "all" || p.status === statusFilter);
          return sendJson(res, 200, { count: rows.length, packages: rows });
        }

        const pkgMatch = req.method === "GET" && path.match(/^\/api\/packages\/(\d+)$/);
        if (pkgMatch) {
          const pkg = getPackageById(Number(pkgMatch[1]));
          if (!pkg) return sendJson(res, 404, { error: "Colis introuvable" });
          return sendJson(res, 200, { package: pkg, events: getEvents(pkg.id) });
        }

        // POST /api/packages : ajouter un colis depuis Home Assistant / Raccourcis Apple / Tasker / n8n
        if (req.method === "POST" && path === "/api/packages") {
          const body = await readJsonBody(req);
          const trackingId = String(body.trackingId || body.tracking_id || body.numero || "").trim();
          if (!trackingId) {
            return sendJson(res, 400, { error: "Champ 'trackingId' requis" });
          }
          const userId = String(body.userId || config.ownerId || "").trim();
          if (!userId) {
            return sendJson(res, 400, { error: "Aucun OWNER_ID ou userId défini" });
          }

          let result = await registerPackageForUser(userId, trackingId, {
            name: body.name || null,
            carrier: body.carrier || null,
            postalCode: body.postalCode || body.postal_code || null,
            pickupCode: body.pickupCode || body.pickup_code || null,
            source: "api",
          });

          if (result.outcome === "not_found" && body.allowPending !== false) {
            result = await registerPendingPackage(
              userId,
              trackingId,
              result.detection?.guessedCarrier || body.carrier || "unknown",
              body.name || null,
              body.postalCode || body.postal_code || null,
              { pickupCode: body.pickupCode || body.pickup_code || null, source: "api" }
            );
          }

          if (result.pkg && client?.isReady?.() && body.notify !== false) {
            try {
              const user = await client.users.fetch(userId);
              if (user) {
                const payload = buildPackageMessage(result.pkg, result.trackingData, {
                  mode: result.outcome === "already_tracked" ? "already_tracked" : "added",
                  cardBuffer: result.cardBuffer,
                });
                payload.content = `🔌 **Colis ajouté via API Homelab** : \`${result.pkg.tracking_id}\``;
                const sent = await user.send(payload);
                if (sent?.id && sent?.channelId) {
                  savePackageLiveMessage(result.pkg.id, sent.channelId, sent.id);
                }
              }
            } catch (err) {
              logger.warn("HEALTH", `Impossible de notifier l'ajout API en MP: ${err.message}`);
            }
          }

          syncHomeAssistantSensor().catch(() => { });
          return sendJson(res, 200, { ok: true, outcome: result.outcome, package: result.pkg || null });
        }
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      logger.warn("HEALTH", `Erreur requête HTTP: ${err.message}`);
      return sendJson(res, 500, { error: err.message });
    }
  });

  serverInstance.on("error", (err) => {
    logger.warn("HEALTH", `Erreur serveur HTTP sur port ${config.healthPort}: ${err.message}`);
  });

  serverInstance.listen(config.healthPort, () => {
    logger.info(
      "HEALTH",
      `API Homelab / Health démarrée sur :${config.healthPort} (/health, /api/summary, /api/packages, /badge/active.svg)`
    );
  });

  return serverInstance;
}

export function stopHealthServer() {
  if (serverInstance) {
    try {
      serverInstance.close();
    } catch {
      // ignore
    }
    serverInstance = null;
  }
}
