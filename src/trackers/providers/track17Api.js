import { config, buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const T17_BASE = "https://api.17track.net/track/v2.2";

function normalize17CarrierName(name = "") {
  const n = name.toLowerCase();
  if (n.includes("chronopost")) return "chronopost";
  if (n.includes("colissimo")) return "colissimo";
  if (n.includes("la poste")) return "laposte";
  if (n.includes("mondial relay")) return "mondialrelay";
  if (n.includes("colis priv")) return "colisprive";
  if (n.includes("relais colis")) return "relaiscolis";
  if (n.includes("vinted")) return "vintedgo";
  if (n.includes("dpd")) return "dpd";
  if (n.includes("gls")) return "gls";
  if (n.includes("dhl")) return "dhl";
  if (n.includes("ups")) return "ups";
  if (n.includes("fedex")) return "fedex";
  if (n.includes("amazon")) return "amazon";
  if (n.includes("bpost")) return "bpost";
  if (n.includes("postnl")) return "postnl";
  if (n.includes("cainiao")) return "cainiao";
  return "unknown";
}

/**
 * Provider optionnel 17TRACK API v2.2 (100 colis gratuits/mois, +2500 transporteurs :
 * Mondial Relay, DPD, UPS, FedEx, Colis Privé, Relais Colis, Vinted Go, Amazon...).
 * S'active automatiquement dès que `apis.track17ApiKey` est défini dans config.json.
 */
export async function queryTrack17Api(trackingId) {
  if (!config.apis.track17ApiKey) return null;

  const headers = {
    "17token": config.apis.track17ApiKey,
    "Content-Type": "application/json",
  };

  // 1. Tenter gettrackinfo directement
  let infoRes = await fetchWithRetry(
    `${T17_BASE}/gettrackinfo`,
    {
      method: "POST",
      headers,
      body: JSON.stringify([{ number: trackingId }]),
    },
    { source: "17TRACK", retries: 1, timeoutMs: 12000 }
  );

  let infoJson = infoRes.ok ? await infoRes.json().catch(() => null) : null;
  let accepted = infoJson?.data?.accepted?.[0];

  // 2. Si non enregistré chez 17TRACK, l'enregistrer puis relire
  if (!accepted) {
    logger.debug("17TRACK", `Enregistrement de ${trackingId} sur 17TRACK...`);
    await fetchWithRetry(
      `${T17_BASE}/register`,
      {
        method: "POST",
        headers,
        body: JSON.stringify([{ number: trackingId, lang: "fr" }]),
      },
      { source: "17TRACK", retries: 1, timeoutMs: 12000 }
    );

    await new Promise((r) => setTimeout(r, 1500));

    infoRes = await fetchWithRetry(
      `${T17_BASE}/gettrackinfo`,
      {
        method: "POST",
        headers,
        body: JSON.stringify([{ number: trackingId }]),
      },
      { source: "17TRACK", retries: 1, timeoutMs: 12000 }
    );
    infoJson = infoRes.ok ? await infoRes.json().catch(() => null) : null;
    accepted = infoJson?.data?.accepted?.[0];
  }

  if (!accepted?.track_info) return null;

  const track = accepted.track_info;
  const providers = track.tracking?.providers || [];
  const rawEvents = [];

  for (const p of providers) {
    for (const evt of p.events || []) {
      const date = evt.time_iso || evt.time_utc || "";
      const label = cleanWhitespace(evt.description || evt.stage || "Mise à jour");
      const location = cleanWhitespace(
        [evt.location, evt.address?.city, evt.address?.country].filter(Boolean).join(", ")
      );
      const code = evt.sub_status || "";
      rawEvents.push({
        date,
        code,
        label,
        location,
        details: [],
        hash: buildEventHash(date, code, label, location),
      });
    }
  }

  const events = sortEventsNewestFirst(rawEvents);
  const latest = events[0];
  const providerName = providers[0]?.provider?.name || "17TRACK";
  const carrier = normalize17CarrierName(providerName);
  const latestStatus = track.latest_status?.status || "";
  const isFinal = latestStatus === "Delivered";
  const status = cleanWhitespace(
    track.latest_event?.description || latest?.label || latestStatus || "En attente"
  );
  const classified = classifyStatus(status, isFinal, latestStatus);

  return {
    found: true,
    pending: events.length === 0,
    carrier,
    carrierLabel: providerName,
    provider: "track17",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery: !isFinal ? track.time_metrics?.estimated_delivery_date?.from || null : null,
    deliveryDate: isFinal ? latest?.date || null : null,
    pickupPoint: null,
    trackingUrl: buildCarrierTrackingUrl(carrier, trackingId),
    events,
    meta: {
      carrierCode17: accepted.carrier || null,
    },
  };
}
