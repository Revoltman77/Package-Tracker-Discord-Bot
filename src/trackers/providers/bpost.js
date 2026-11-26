import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const BPOST_ENDPOINT = "https://track.bpost.cloud/track/items";

/**
 * Interroge l'API JSON publique bpost (Belgique / livraisons BE <-> FR).
 */
export async function queryBpost(trackingId) {
  const url = `${BPOST_ENDPOINT}?itemIdentifier=${encodeURIComponent(trackingId)}`;
  logger.debug("BPOST", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        Referer: "https://track.bpost.cloud/",
      },
    },
    { source: "BPOST", retries: 1, timeoutMs: 10000 }
  );

  if (!response.ok) return null;

  const data = await response.json().catch(() => null);
  const item = data?.items?.[0];
  if (!item || !Array.isArray(item.events) || item.events.length === 0) {
    return null;
  }

  const events = sortEventsNewestFirst(
    item.events.map((evt, idx) => {
      const date = evt.date ? `${evt.date}${evt.time ? `T${evt.time}` : ""}` : "";
      const label = cleanWhitespace(
        evt.key?.FR?.description ||
          evt.key?.EN?.description ||
          evt.description ||
          "Événement bpost"
      );
      const location = cleanWhitespace(
        [evt.location?.locationName, evt.location?.countryCode].filter(Boolean).join(", ")
      );
      const code = evt.key?.code || "";
      return {
        date,
        code,
        label,
        location,
        details: [],
        _order: idx,
        hash: buildEventHash(date, code, label, location),
      };
    })
  );

  const latest = events[0];
  const isFinal =
    item.processOverview?.activeStepTextKey === "DELIVERED" ||
    Boolean(item.deliveryDate);

  const status = latest?.label || "En transit (bpost)";
  const classified = classifyStatus(status, isFinal, latest?.code);

  return {
    found: true,
    pending: false,
    carrier: "bpost",
    carrierLabel: "bpost",
    provider: "bpost",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery: !isFinal ? item.expectedDeliveryDate || null : null,
    deliveryDate: isFinal ? item.deliveryDate || latest?.date || null : null,
    pickupPoint: item.pickupPoint?.name || null,
    trackingUrl: buildCarrierTrackingUrl("bpost", trackingId),
    events,
    meta: {},
  };
}
