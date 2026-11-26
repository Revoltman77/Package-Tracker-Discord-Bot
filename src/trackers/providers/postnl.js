import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const POSTNL_ENDPOINT = "https://jouw.postnl.nl/track-and-trace/api/trackAndTrace";

/**
 * Interroge l'API JSON publique PostNL (Pays-Bas / colis européens vers la France).
 */
export async function queryPostNl(trackingId) {
  const url = `${POSTNL_ENDPOINT}/${encodeURIComponent(trackingId)}-FR-00000?language=fr`;
  logger.debug("POSTNL", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        Referer: "https://jouw.postnl.nl/track-and-trace/",
      },
    },
    { source: "POSTNL", retries: 1, timeoutMs: 10000 }
  );

  if (!response.ok) return null;

  const data = await response.json().catch(() => null);
  const colliMap = data?.colli;
  if (!colliMap || typeof colliMap !== "object") return null;

  const colli = Object.values(colliMap)[0];
  if (!colli) return null;

  const observations = Array.isArray(colli.observations) ? colli.observations : [];
  if (observations.length === 0 && !colli.statusPhase) return null;

  const events = sortEventsNewestFirst(
    observations.map((obs, idx) => {
      const date = obs.observationDate || "";
      const label = cleanWhitespace(obs.description || "Événement PostNL");
      const code = obs.observationCode || "";
      const location = cleanWhitespace(obs.location || "");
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
  const isFinal = Boolean(colli.isDelivered || colli.statusPhase?.index >= 4);
  const status = latest?.label || colli.statusPhase?.message || "En transit (PostNL)";
  const classified = classifyStatus(status, isFinal, latest?.code);

  return {
    found: true,
    pending: events.length === 0,
    carrier: "postnl",
    carrierLabel: "PostNL",
    provider: "postnl",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: Math.min(5, Math.max(1, Number(colli.statusPhase?.index) || classified.defaultStep)),
    stepTotal: 5,
    estimatedDelivery: !isFinal ? colli.eta?.start || null : null,
    deliveryDate: isFinal ? colli.deliveryDate || latest?.date || null : null,
    pickupPoint: null,
    trackingUrl: buildCarrierTrackingUrl("postnl", trackingId),
    events,
    meta: {},
  };
}
