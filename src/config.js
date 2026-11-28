import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = join(__dirname, "..");

function loadRawConfig() {
  const localPath = join(ROOT_DIR, "config.local.json");
  const defaultPath = join(ROOT_DIR, "config.json");
  const filePath = existsSync(localPath) ? localPath : defaultPath;

  if (!existsSync(filePath)) {
    return {};
  }

  return JSON.parse(readFileSync(filePath, "utf-8"));
}

const raw = loadRawConfig();

const ownerId = (process.env.OWNER_ID ?? raw.ownerId ?? "").toString().trim();
const envAllowed = process.env.ALLOWED_USER_IDS
  ? process.env.ALLOWED_USER_IDS.split(",").map((s) => s.trim()).filter(Boolean)
  : [];
const allowedSet = new Set([
  ...(Array.isArray(raw.allowedUserIds) ? raw.allowedUserIds.map(String).filter(Boolean) : []),
  ...envAllowed,
]);
if (ownerId) allowedSet.add(ownerId);

const checkIntervalMinutes = Math.max(
  2,
  Number(process.env.CHECK_INTERVAL_MINUTES || raw.checkIntervalMinutes || 10)
);
const deliveryCheckIntervalMinutes = Math.max(
  2,
  Math.min(
    checkIntervalMinutes,
    Number(process.env.DELIVERY_CHECK_INTERVAL_MINUTES || raw.deliveryCheckIntervalMinutes || 4)
  )
);
const nightCheckIntervalMinutes = Math.max(
  checkIntervalMinutes,
  Number(process.env.NIGHT_CHECK_INTERVAL_MINUTES || raw.nightCheckIntervalMinutes || 30)
);

export function parseQuietHours(rawStr) {
  const s = String(rawStr || "").trim();
  if (!s || s.toLowerCase() === "off" || s.toLowerCase() === "false") return null;
  const m = s.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const startH = Number(m[1]);
  const startM = Number(m[2]);
  const endH = Number(m[3]);
  const endM = Number(m[4]);
  if (startH > 23 || endH > 23 || startM > 59 || endM > 59) return null;
  return {
    raw: s,
    startMinutes: startH * 60 + startM,
    endMinutes: endH * 60 + endM,
  };
}

export function getLocalTimeParts(date = new Date(), timeZone = "Europe/Paris") {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour === "24" ? 0 : parts.hour);
  const minute = Number(parts.minute);
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
  };
}

export function isInQuietHours(quietWindow, date = new Date(), timeZone = "Europe/Paris") {
  if (!quietWindow) return false;
  const { totalMinutes } = getLocalTimeParts(date, timeZone);
  const { startMinutes, endMinutes } = quietWindow;
  if (startMinutes === endMinutes) return false;
  if (startMinutes < endMinutes) {
    return totalMinutes >= startMinutes && totalMinutes < endMinutes;
  }
  // Fenêtre traversant minuit (ex: 23:00-07:00)
  return totalMinutes >= startMinutes || totalMinutes < endMinutes;
}

function parseFreeMobileRecipients() {
  const list = [];
  const rawMulti = process.env.FREE_MOBILE_RECIPIENTS || raw.freeMobile?.recipients || "";
  if (Array.isArray(rawMulti)) {
    for (const item of rawMulti) {
      if (item?.user && item?.pass) {
        list.push({ name: item.name || "default", user: String(item.user), pass: String(item.pass) });
      }
    }
  } else if (typeof rawMulti === "string" && rawMulti.trim()) {
    for (const entry of rawMulti.split(",")) {
      const parts = entry.trim().split(":");
      if (parts.length >= 3) {
        list.push({ name: parts[0].trim() || "default", user: parts[1].trim(), pass: parts.slice(2).join(":").trim() });
      } else if (parts.length === 2) {
        list.push({ name: "default", user: parts[0].trim(), pass: parts[1].trim() });
      }
    }
  }
  const singleUser = (process.env.FREE_MOBILE_USER || raw.freeMobile?.user || "").trim();
  const singlePass = (process.env.FREE_MOBILE_PASS || raw.freeMobile?.pass || "").trim();
  if (singleUser && singlePass && !list.some((r) => r.user === singleUser)) {
    list.unshift({ name: "default", user: singleUser, pass: singlePass });
  }
  return list;
}

function inferImapHost(email) {
  const domain = String(email || "").trim().toLowerCase().split("@")[1] || "";
  if (!domain) return "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "imap.gmail.com";
  if (["outlook.com", "outlook.fr", "hotmail.com", "hotmail.fr", "live.com", "live.fr", "msn.com"].includes(domain)) {
    return "outlook.office365.com";
  }
  if (domain.startsWith("yahoo.")) return "imap.mail.yahoo.com";
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") return "imap.mail.me.com";
  if (domain === "orange.fr" || domain === "wanadoo.fr") return "imap.orange.fr";
  if (domain === "free.fr") return "imap.free.fr";
  if (domain === "laposte.net") return "imap.laposte.net";
  if (domain === "sfr.fr") return "imap.sfr.fr";
  if (domain === "bbox.fr") return "imap4.bbox.fr";
  if (domain === "infomaniak.com" || domain === "ik.me" || domain === "ikmail.com") return "mail.infomaniak.com";
  return "";
}

function parsePickupReminderDays(val) {
  if (val === "off" || val === "false" || val === "" || val === null) return [];
  const rawList = Array.isArray(val) ? val : String(val).split(",");
  return [...new Set(rawList.map((n) => Number(String(n).trim())).filter((n) => Number.isFinite(n) && n >= 1 && n <= 30))].sort(
    (a, b) => a - b
  );
}

const rawMorningBrief = process.env.MORNING_BRIEF_HOUR ?? raw.morningBriefHour ?? 8;
const morningBriefHour =
  String(rawMorningBrief).toLowerCase() === "off" || String(rawMorningBrief).toLowerCase() === "false"
    ? -1
    : Number.isFinite(Number(rawMorningBrief)) && Number(rawMorningBrief) >= 0 && Number(rawMorningBrief) <= 23
      ? Number(rawMorningBrief)
      : -1;

const imapUser = (process.env.IMAP_USER || raw.imap?.user || "").trim();
const imapPass = (process.env.IMAP_PASS || raw.imap?.pass || "").trim();
const imapHost = (process.env.IMAP_HOST || raw.imap?.host || inferImapHost(imapUser)).trim();
const imapExplicitEnabled =
  process.env.IMAP_ENABLED !== undefined
    ? process.env.IMAP_ENABLED === "true"
    : raw.imap?.enabled !== undefined
      ? Boolean(raw.imap.enabled)
      : Boolean(imapHost && imapUser && imapPass);

export const config = {
  version: "2.1.0",
  timezone: process.env.TZ || raw.timezone || "Europe/Paris",
  token: process.env.DISCORD_TOKEN || raw.token || "",
  clientId: process.env.DISCORD_CLIENT_ID || raw.clientId || "",
  ownerId,
  allowedUserIds: [...allowedSet],
  restrictToAllowedUsers:
    process.env.RESTRICT_TO_ALLOWED_USERS !== undefined
      ? process.env.RESTRICT_TO_ALLOWED_USERS !== "false"
      : raw.restrictToAllowedUsers !== false,
  checkIntervalMinutes,
  deliveryCheckIntervalMinutes,
  nightCheckIntervalMinutes,
  quietHours: parseQuietHours(process.env.QUIET_HOURS ?? raw.quietHours ?? ""),
  morningBriefHour,
  stalePackageDays: Math.max(0, Number(process.env.STALE_PACKAGE_DAYS ?? raw.stalePackageDays ?? 5)),
  pickupReminderDays: parsePickupReminderDays(
    process.env.PICKUP_REMINDER_DAYS ?? raw.pickupReminderDays ?? "3,6"
  ),
  enableRouteMap:
    process.env.ENABLE_ROUTE_MAP !== undefined
      ? process.env.ENABLE_ROUTE_MAP !== "false"
      : raw.enableRouteMap !== false,
  editLiveMessage:
    process.env.EDIT_LIVE_MESSAGE !== undefined
      ? process.env.EDIT_LIVE_MESSAGE === "true"
      : Boolean(raw.editLiveMessage),
  notifyOnStartup:
    process.env.NOTIFY_ON_STARTUP !== undefined
      ? process.env.NOTIFY_ON_STARTUP === "true"
      : Boolean(raw.notifyOnStartup),
  logLevel: (process.env.LOG_LEVEL || raw.logLevel || "INFO").toUpperCase(),
  dataDir: process.env.DATA_DIR || join(ROOT_DIR, "data"),
  logDir: process.env.LOG_DIR || join(ROOT_DIR, "logs"),
  defaultPostalCode: process.env.DEFAULT_POSTAL_CODE || raw.defaultPostalCode || "",
  discordChannelId: (process.env.DISCORD_CHANNEL_ID || raw.discordChannelId || "").trim(),
  healthPort: Math.max(0, Number(process.env.HEALTH_PORT || raw.healthPort || 0)),
  apiToken: (process.env.API_TOKEN || raw.apiToken || "").trim(),
  notifications: {
    criticalOnly:
      process.env.EXTERNAL_ALERTS_CRITICAL_ONLY !== undefined
        ? process.env.EXTERNAL_ALERTS_CRITICAL_ONLY !== "false"
        : raw.notifications?.criticalOnly !== false,
    freeMobileRecipients: parseFreeMobileRecipients(),
    ntfyServer: (process.env.NTFY_SERVER || raw.ntfy?.server || "https://ntfy.sh").replace(/\/+$/, ""),
    ntfyTopic: (process.env.NTFY_TOPIC || raw.ntfy?.topic || "").trim(),
    ntfyToken: (process.env.NTFY_TOKEN || raw.ntfy?.token || "").trim(),
    webhookUrls: String(process.env.WEBHOOK_URL || raw.webhook?.url || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s)),
    webhookSecret: (process.env.WEBHOOK_SECRET || raw.webhook?.secret || "").trim(),
    homeAssistant: {
      url: (process.env.HOME_ASSISTANT_URL || raw.homeAssistant?.url || "").trim().replace(/\/+$/, ""),
      token: (process.env.HOME_ASSISTANT_TOKEN || raw.homeAssistant?.token || "").trim(),
      notifyService: (process.env.HOME_ASSISTANT_NOTIFY_SERVICE || raw.homeAssistant?.notifyService || "").trim(),
      entityId: (process.env.HOME_ASSISTANT_ENTITY_ID || raw.homeAssistant?.entityId || "sensor.package_tracker").trim(),
    },
  },
  imap: {
    enabled: Boolean(imapExplicitEnabled && imapHost && imapUser && imapPass),
    host: imapHost,
    port: Number(process.env.IMAP_PORT || raw.imap?.port || 993),
    secure:
      process.env.IMAP_SECURE !== undefined
        ? process.env.IMAP_SECURE !== "false"
        : raw.imap?.secure !== false,
    user: imapUser,
    pass: imapPass,
    mailbox: (process.env.IMAP_MAILBOX || raw.imap?.mailbox || "INBOX").trim(),
    checkIntervalMinutes: Math.max(2, Number(process.env.IMAP_CHECK_INTERVAL_MINUTES || raw.imap?.checkIntervalMinutes || 10)),
    lookbackDays: Math.max(1, Math.min(30, Number(process.env.IMAP_LOOKBACK_DAYS || raw.imap?.lookbackDays || 3))),
    targetUserId: (process.env.IMAP_TARGET_USER_ID || raw.imap?.targetUserId || ownerId || "").trim(),
    markSeen:
      process.env.IMAP_MARK_SEEN !== undefined
        ? process.env.IMAP_MARK_SEEN === "true"
        : Boolean(raw.imap?.markSeen),
  },
  apis: {
    laposteApiKey: process.env.LAPOSTE_API_KEY || raw.apis?.laposteApiKey || "",
    dhlApiKey: process.env.DHL_API_KEY || raw.apis?.dhlApiKey || "",
    track17ApiKey: process.env.TRACK17_API_KEY || raw.apis?.track17ApiKey || "",
  },
};

export function isUserAllowed(userId) {
  if (!config.restrictToAllowedUsers) return true;
  return config.allowedUserIds.includes(String(userId));
}

export const CARRIERS = {
  chronopost: {
    id: "chronopost",
    name: "Chronopost",
    emoji: "⚡",
    colorHex: "#0072CE",
    accentHex: "#3B9EFF",
    colorInt: 0x0072ce,
    trackingUrl: "https://www.chronopost.fr/tracking-no-cms/suivi-page?langue=fr&listeNumerosLT={id}",
    liveMapUrl: "https://www.chronopost.fr/tracking-no-cms/suivi-page?langue=fr&listeNumerosLT={id}",
    liveKeyless: true,
  },
  colissimo: {
    id: "colissimo",
    name: "Colissimo",
    emoji: "📦",
    colorHex: "#F58220",
    accentHex: "#FFA24C",
    colorInt: 0xf58220,
    trackingUrl: "https://www.laposte.fr/outils/suivre-vos-envois?code={id}",
    liveKeyless: true,
  },
  laposte: {
    id: "laposte",
    name: "La Poste",
    emoji: "📮",
    colorHex: "#FFCB05",
    accentHex: "#FFE066",
    colorInt: 0xffcb05,
    trackingUrl: "https://www.laposte.fr/outils/suivre-vos-envois?code={id}",
    liveKeyless: true,
  },
  gls: {
    id: "gls",
    name: "GLS",
    emoji: "🚚",
    colorHex: "#061AB1",
    accentHex: "#3D5AFE",
    colorInt: 0x061ab1,
    trackingUrl: "https://gls-group.com/FR/fr/suivi-colis/?match={id}",
    liveKeyless: true,
  },
  cainiao: {
    id: "cainiao",
    name: "Cainiao / International",
    emoji: "🌏",
    colorHex: "#FF6A00",
    accentHex: "#FF9240",
    colorInt: 0xff6a00,
    trackingUrl: "https://global.cainiao.com/newDetail.htm?mailNoList={id}",
    liveKeyless: true,
  },
  bpost: {
    id: "bpost",
    name: "bpost",
    emoji: "🇧🇪",
    colorHex: "#E30613",
    accentHex: "#FF4D57",
    colorInt: 0xe30613,
    trackingUrl: "https://track.bpost.cloud/btr/web/#/search?itemCode={id}&lang=fr",
    liveKeyless: true,
  },
  postnl: {
    id: "postnl",
    name: "PostNL",
    emoji: "🇳🇱",
    colorHex: "#FF6200",
    accentHex: "#FF8F40",
    colorInt: 0xff6200,
    trackingUrl: "https://postnl.post/details/?barcodes={id}",
    liveKeyless: true,
  },
  dhl: {
    id: "dhl",
    name: "DHL",
    emoji: "✈️",
    colorHex: "#D40511",
    accentHex: "#FFCC00",
    colorInt: 0xd40511,
    trackingUrl: "https://www.dhl.com/fr-fr/home/suivi.html?tracking-id={id}",
    liveKeyless: false,
  },
  mondialrelay: {
    id: "mondialrelay",
    name: "Mondial Relay",
    emoji: "🏪",
    colorHex: "#96154A",
    accentHex: "#D43F7B",
    colorInt: 0x96154a,
    trackingUrl: "https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition={id}",
    liveKeyless: false,
  },
  dpd: {
    id: "dpd",
    name: "DPD",
    emoji: "🔴",
    colorHex: "#DC0032",
    accentHex: "#FF3D68",
    colorInt: 0xdc0032,
    trackingUrl: "https://www.dpd.fr/trace/{id}",
    liveKeyless: false,
  },
  ups: {
    id: "ups",
    name: "UPS",
    emoji: "🟤",
    colorHex: "#FFB500",
    accentHex: "#FFD15C",
    colorInt: 0xffb500,
    trackingUrl: "https://www.ups.com/track?loc=fr_FR&tracknum={id}",
    liveKeyless: false,
  },
  fedex: {
    id: "fedex",
    name: "FedEx",
    emoji: "🟣",
    colorHex: "#4D148C",
    accentHex: "#8C4CE6",
    colorInt: 0x4d148c,
    trackingUrl: "https://www.fedex.com/fedextrack/?trknbr={id}&cntry_code=fr",
    liveKeyless: false,
  },
  colisprive: {
    id: "colisprive",
    name: "Colis Privé",
    emoji: "📬",
    colorHex: "#00A9E0",
    accentHex: "#4DC9F2",
    colorInt: 0x00a9e0,
    trackingUrl: "https://colisprive.fr/",
    liveKeyless: true,
    needsPostalCode: true,
  },
  relaiscolis: {
    id: "relaiscolis",
    name: "Relais Colis",
    emoji: "🛍️",
    colorHex: "#E6007E",
    accentHex: "#FF4DA8",
    colorInt: 0xe6007e,
    trackingUrl: "https://www.relaiscolis.com/suivi-de-colis/",
    liveKeyless: false,
  },
  vintedgo: {
    id: "vintedgo",
    name: "Vinted Go",
    emoji: "👕",
    colorHex: "#007782",
    accentHex: "#2AB3BF",
    colorInt: 0x007782,
    trackingUrl: "https://vintedgo.com/fr/tracking/{id}",
    liveKeyless: false,
  },
  amazon: {
    id: "amazon",
    name: "Amazon Logistics",
    emoji: "📦",
    colorHex: "#FF9900",
    accentHex: "#FFB84D",
    colorInt: 0xff9900,
    trackingUrl: "https://www.amazon.fr/gp/your-account/order-history",
    liveKeyless: false,
  },
  unknown: {
    id: "unknown",
    name: "Transporteur",
    emoji: "📦",
    colorHex: "#5865F2",
    accentHex: "#7983F5",
    colorInt: 0x5865f2,
    trackingUrl: "https://t.17track.net/fr#nums={id}",
    liveKeyless: false,
  },
};

export function getCarrierMeta(carrierId, customLabel = null) {
  const key = (carrierId || "unknown").toLowerCase();
  const base = CARRIERS[key] || CARRIERS.unknown;
  return {
    ...base,
    name: customLabel || base.name,
  };
}

export function buildCarrierTrackingUrl(carrierId, trackingId, explicitUrl = null) {
  if (explicitUrl && /^https?:\/\//i.test(explicitUrl)) return explicitUrl;
  const meta = getCarrierMeta(carrierId);
  return meta.trackingUrl.replace("{id}", encodeURIComponent(trackingId));
}

export function buildCarrierLiveMapUrl(carrierId, trackingId) {
  const meta = getCarrierMeta(carrierId);
  if (!meta.liveMapUrl) return null;
  return meta.liveMapUrl.replace("{id}", encodeURIComponent(trackingId));
}

export function buildGoogleMapsDirectionsUrl(address) {
  const clean = String(address || "").trim();
  if (!clean) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(clean)}`;
}
