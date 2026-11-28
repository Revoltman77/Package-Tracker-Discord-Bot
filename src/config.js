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

export const config = {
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
