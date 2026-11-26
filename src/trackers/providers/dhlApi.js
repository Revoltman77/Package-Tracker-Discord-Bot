import { config, buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const DHL_ENDPOINT = "https://api-eu.dhl.com/track/shipments";

/**
 * Interroge l'API officielle DHL Unified Shipment Tracking (gratuite avec clé developer.dhl.com).
 * Activé automatiquement dès que `apis.dhlApiKey` est renseigné dans config.json.
 */
export async function queryDhlApi(trackingId) {
  if (!config.apis.dhlApiKey) return null;

  const url = `${DHL_ENDPOINT}?trackingNumber=${encodeURIComponent(trackingId)}&language=fr`;
  logger.debug("DHL_API", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        "DHL-API-Key": config.apis.dhlApiKey,
      },
    },
    { source: "DHL_API", retries: 1, timeoutMs: 10000 }
  );

  if (!response.ok) return null;

  const data = await response.json().catch(() => null);
  const shipment = data?.shipments?.[0];
  if (!shipment) return null;

  const rawEvents = Array.isArray(shipment.events) ? shipment.events : [];
  const events = sortEventsNewestFirst(
    rawEvents.map((evt, idx) => {
      const date = evt.timestamp || "";
      const label = cleanWhitespace(evt.description || evt.status || "Événement DHL");
      const code = evt.statusCode || "";
      const addr = evt.location?.address;
      const location = cleanWhitespace(
        [addr?.addressLocality, addr?.countryCode].filter(Boolean).join(", ")
      );
      return {
        date,
        code,
        label,
        location,
        details: evt.remark ? [cleanWhitespace(evt.remark)] : [],
        _order: rawEvents.length - idx,
        hash: buildEventHash(date, code, label, location),
      };
    })
  );

  const latest = events[0];
  const statusCode = String(shipment.status?.statusCode || "").toLowerCase();
  const isFinal = statusCode === "delivered";
  const status = cleanWhitespace(
    shipment.status?.description || shipment.status?.status || latest?.label || "En transit (DHL)"
  );
  const classified = classifyStatus(status, isFinal, statusCode);

  const serviceName = shipment.service ? `DHL (${shipment.service})` : "DHL";

  return {
    found: true,
    pending: events.length === 0,
    carrier: "dhl",
    carrierLabel: serviceName,
    provider: "dhl_api",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery: !isFinal ? shipment.estimatedTimeOfDelivery || null : null,
    deliveryDate: isFinal ? latest?.date || null : null,
    pickupPoint: null,
    trackingUrl: buildCarrierTrackingUrl("dhl", trackingId),
    events,
    meta: {
      service: shipment.service || null,
    },
  };
}
