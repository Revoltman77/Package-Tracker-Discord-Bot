import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const GLS_ENDPOINT = "https://gls-group.com/app/service/open/rest/FR/fr/rstt029";

function parseGlsDate(dateStr, timeStr) {
  if (!dateStr) return "";
  // Format habituel GLS : "2026-07-18" + "14:22:00" ou "18.07.2026"
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    return timeStr ? `${dateStr}T${timeStr}` : dateStr;
  }
  const fr = dateStr.match(/(\d{2})[./-](\d{2})[./-](\d{4})/);
  if (fr) {
    return `${fr[3]}-${fr[2]}-${fr[1]}${timeStr ? `T${timeStr}` : "T00:00:00"}`;
  }
  return `${dateStr} ${timeStr || ""}`.trim();
}

/**
 * Interroge l'API REST publique GLS France/Europe.
 */
export async function queryGls(trackingId) {
  const url = `${GLS_ENDPOINT}?match=${encodeURIComponent(trackingId)}&type=&caller=witt002&millis=${Date.now()}`;
  logger.debug("GLS", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        Referer: "https://gls-group.com/FR/fr/suivi-colis/",
      },
    },
    { source: "GLS", retries: 1, timeoutMs: 10000 }
  );

  if (response.status === 404 || response.status === 400) return null;
  if (!response.ok) return null;

  const data = await response.json().catch(() => null);
  const parcel = data?.tuStatus?.[0];
  if (!parcel || !Array.isArray(parcel.history) || parcel.history.length === 0) {
    return null;
  }

  const events = sortEventsNewestFirst(
    parcel.history.map((h, idx) => {
      const date = parseGlsDate(h.date, h.time);
      const label = cleanWhitespace(h.evtDscr || "Événement GLS");
      const locParts = [h.address?.city, h.address?.countryName || h.address?.countryCode].filter(Boolean);
      const location = locParts.join(", ");
      const code = h.evtCode || "";
      return {
        date,
        code,
        label,
        location,
        details: [],
        _order: parcel.history.length - idx,
        hash: buildEventHash(date, code, label, location),
      };
    })
  );

  const progress = parcel.progressBar || {};
  const isFinal =
    progress.statusBar === "DELIVERED" ||
    String(progress.statusInfo || "").toLowerCase().includes("livr");

  const latest = events[0];
  const status = latest?.label || progress.statusInfo || "En transit (GLS)";
  const classified = classifyStatus(status, isFinal, latest?.code);

  const stepId = Math.min(5, Math.max(1, Number(progress.level) || classified.defaultStep));
  const estimatedDelivery = !isFinal && parcel.arrivalTime?.value ? parcel.arrivalTime.value : null;

  let pickupPoint = null;
  if (parcel.parcelShop?.name) {
    pickupPoint = [parcel.parcelShop.name, parcel.parcelShop.street, parcel.parcelShop.zipCode, parcel.parcelShop.city]
      .filter(Boolean)
      .join(" - ");
  }

  return {
    found: true,
    pending: false,
    carrier: "gls",
    carrierLabel: "GLS",
    provider: "gls",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId,
    stepTotal: 5,
    estimatedDelivery,
    deliveryDate: isFinal ? latest?.date || null : null,
    pickupPoint,
    trackingUrl: buildCarrierTrackingUrl("gls", trackingId),
    events,
    meta: {
      tuNo: parcel.tuNo || trackingId,
    },
  };
}
