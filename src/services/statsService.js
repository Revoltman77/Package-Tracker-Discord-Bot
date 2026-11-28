import { EmbedBuilder } from "discord.js";
import { getCarrierMeta } from "../config.js";
import { getAllPackagesWithTimeline } from "../database.js";

function formatDurationHours(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return "—";
  if (hours < 24) return `${Math.round(hours)}h`;
  const days = Math.floor(hours / 24);
  const remH = Math.round(hours % 24);
  return remH > 0 ? `${days}j ${remH}h` : `${days}j`;
}

function parseSqlOrIsoDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const iso = s.includes("T") ? s : s.replace(" ", "T");
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`;
  const ms = new Date(normalized).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Calcule les statistiques complètes de suivi (délais réels par transporteur, volumes, incidents).
 */
export function computeUserStats(userId, rows = null) {
  const packages = rows || getAllPackagesWithTimeline(userId);
  const now = new Date();
  const currentMonthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  const summary = {
    total: packages.length,
    active: 0,
    delivered: 0,
    archived: 0,
    exceptions: 0,
    deliveredThisMonth: 0,
    emailImported: 0,
    avgDeliveryHours: null,
    fastestDelivery: null,
    slowestDelivery: null,
    byCarrier: [],
  };

  const carrierMap = new Map();
  const allDurations = [];

  for (const pkg of packages) {
    if (pkg.status === "active") summary.active++;
    else if (pkg.status === "delivered") summary.delivered++;
    else summary.archived++;

    if (pkg.last_category === "exception") summary.exceptions++;
    if (pkg.source === "email") summary.emailImported++;

    const carrierId = pkg.carrier || "unknown";
    if (!carrierMap.has(carrierId)) {
      carrierMap.set(carrierId, {
        carrier: carrierId,
        label: pkg.carrier_label || getCarrierMeta(carrierId).name,
        total: 0,
        delivered: 0,
        exceptions: 0,
        durationsHours: [],
      });
    }
    const cStat = carrierMap.get(carrierId);
    cStat.total++;
    if (pkg.last_category === "exception") cStat.exceptions++;

    if (pkg.status === "delivered") {
      cStat.delivered++;
      const delivMs = parseSqlOrIsoDate(pkg.delivered_at || pkg.latest_event_date || pkg.updated_at);
      if (delivMs) {
        const d = new Date(delivMs);
        const mKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
        if (mKey === currentMonthKey) summary.deliveredThisMonth++;
      }

      const startMs = parseSqlOrIsoDate(pkg.first_event_date || pkg.created_at);
      if (startMs && delivMs && delivMs > startMs) {
        const hours = (delivMs - startMs) / 3_600_000;
        // Ignorer les durées aberrantes (> 120 jours ou < 15 min)
        if (hours >= 0.25 && hours <= 24 * 120) {
          cStat.durationsHours.push(hours);
          allDurations.push({
            hours,
            label: pkg.name || pkg.tracking_id,
            carrier: cStat.label,
          });
        }
      }
    }
  }

  if (allDurations.length > 0) {
    const sum = allDurations.reduce((acc, x) => acc + x.hours, 0);
    summary.avgDeliveryHours = sum / allDurations.length;
    allDurations.sort((a, b) => a.hours - b.hours);
    summary.fastestDelivery = allDurations[0];
    summary.slowestDelivery = allDurations[allDurations.length - 1];
  }

  summary.byCarrier = [...carrierMap.values()]
    .map((c) => ({
      ...c,
      avgHours:
        c.durationsHours.length > 0
          ? c.durationsHours.reduce((a, b) => a + b, 0) / c.durationsHours.length
          : null,
    }))
    .sort((a, b) => b.total - a.total);

  return summary;
}

export function buildStatsEmbed(stats) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📊 Statistiques de tes livraisons")
    .setTimestamp();

  if (stats.total === 0) {
    embed.setDescription(
      "Aucun colis enregistré pour le moment ! Envoie-moi un numéro de suivi en MP pour démarrer tes statistiques."
    );
    return embed;
  }

  const overview = [
    `📦 **Total suivi :** ${stats.total} colis (${stats.active} actif(s) · ${stats.delivered} livré(s) · ${stats.archived} archivé(s))`,
    `📅 **Livrés ce mois-ci :** ${stats.deliveredThisMonth}`,
    `⏱️ **Délai moyen global :** ${formatDurationHours(stats.avgDeliveryHours)}`,
  ];
  if (stats.exceptions > 0) {
    overview.push(`⚠️ **Colis avec incident :** ${stats.exceptions}`);
  }
  if (stats.emailImported > 0) {
    overview.push(`📧 **Importés par e-mail :** ${stats.emailImported}`);
  }

  embed.setDescription(overview.join("\n"));

  if (stats.byCarrier.length > 0) {
    const carrierLines = stats.byCarrier.slice(0, 10).map((c) => {
      const meta = getCarrierMeta(c.carrier, c.label);
      const avgPart = c.avgHours ? ` · moy. **${formatDurationHours(c.avgHours)}**` : "";
      const errPart = c.exceptions > 0 ? ` · ⚠️ ${c.exceptions}` : "";
      return `${meta.emoji} **${meta.name}** : ${c.total} colis (${c.delivered} livré(s))${avgPart}${errPart}`;
    });
    embed.addFields({
      name: "🚚 Classement & délais par transporteur",
      value: carrierLines.join("\n"),
      inline: false,
    });
  }

  if (stats.fastestDelivery && stats.slowestDelivery && stats.delivered >= 2) {
    embed.addFields({
      name: "🏆 Records de livraison",
      value:
        `⚡ **Plus rapide :** ${stats.fastestDelivery.label} (${stats.fastestDelivery.carrier}) — **${formatDurationHours(stats.fastestDelivery.hours)}**\n` +
        `🐢 **Plus long :** ${stats.slowestDelivery.label} (${stats.slowestDelivery.carrier}) — **${formatDurationHours(stats.slowestDelivery.hours)}**`,
      inline: false,
    });
  }

  return embed;
}

function escapeCsvCell(val) {
  const str = String(val ?? "").replace(/\r?\n/g, " ");
  if (/[;"\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Génère un fichier CSV UTF-8 avec BOM (directement lisible dans Excel FR) de tous les colis d'un utilisateur.
 */
export function buildPackagesCsv(userId, rows = null) {
  const packages = rows || getAllPackagesWithTimeline(userId);
  const headers = [
    "ID",
    "Numéro de suivi",
    "Nom",
    "Transporteur",
    "Statut",
    "Catégorie",
    "Dernier libellé",
    "Date ajout",
    "1er scan",
    "Livré le",
    "Délai (jours)",
    "Point de retrait",
    "Source",
  ];

  const lines = [headers.join(";")];
  for (const pkg of packages) {
    const startMs = parseSqlOrIsoDate(pkg.first_event_date || pkg.created_at);
    const endMs = pkg.status === "delivered" ? parseSqlOrIsoDate(pkg.delivered_at || pkg.latest_event_date) : null;
    const days =
      startMs && endMs && endMs > startMs ? ((endMs - startMs) / 86_400_000).toFixed(1).replace(".", ",") : "";

    const row = [
      pkg.id,
      pkg.tracking_id,
      pkg.name || "",
      pkg.carrier_label || pkg.carrier,
      pkg.status,
      pkg.last_category || "",
      pkg.last_status || "",
      pkg.created_at || "",
      pkg.first_event_date || "",
      pkg.delivered_at || "",
      days,
      pkg.last_pickup_point || "",
      pkg.source || "manual",
    ];
    lines.push(row.map(escapeCsvCell).join(";"));
  }

  return Buffer.from(`\uFEFF${lines.join("\r\n")}`, "utf-8");
}
