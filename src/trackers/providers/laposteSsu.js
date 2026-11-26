import { config, buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const SSU_BASE = "https://www.laposte.fr/ssu/sun/back/suivi-unifie";
const OKAPI_BASE = "https://api.laposte.fr/suivi/v2/idships";

function mapLaPosteProduct(product) {
  const p = String(product || "").toLowerCase();
  if (p.includes("chrono")) return { carrier: "chronopost", carrierLabel: "Chronopost" };
  if (p.includes("colissimo")) return { carrier: "colissimo", carrierLabel: "Colissimo" };
  if (p.includes("courrier") || p.includes("lettre") || p.includes("poste")) {
    return { carrier: "laposte", carrierLabel: "La Poste" };
  }
  return { carrier: "laposte", carrierLabel: product ? `La Poste (${product})` : "La Poste" };
}

function parseShipmentPayload(trackingId, shipment, providerName = "laposte_ssu") {
  const { carrier, carrierLabel } = mapLaPosteProduct(shipment.product);

  const rawEvents = Array.isArray(shipment.event) ? shipment.event : [];
  const events = sortEventsNewestFirst(
    rawEvents.map((evt, idx) => {
      const date = evt.date || "";
      const code = evt.code || "";
      const label = cleanWhitespace(evt.label || "Mise à jour");
      const location = cleanWhitespace(evt.site || evt.location || "");
      return {
        date,
        code,
        label,
        location,
        details: [],
        _order: typeof evt.order === "number" ? evt.order : idx,
        hash: buildEventHash(date, code, label, location),
      };
    })
  );

  const isFinal = Boolean(shipment.isFinal);
  const latest = events[0];
  const status = latest?.label || shipment.currentState?.shortLabel || "En attente d'informations";
  const classified = classifyStatus(status, isFinal, latest?.code);

  const timeline = Array.isArray(shipment.timeline) ? shipment.timeline : [];
  const activeTimelineSteps = timeline.filter((t) => t.status === true);
  const stepId =
    shipment.currentState?.stepId ||
    (activeTimelineSteps.length > 0 ? activeTimelineSteps.length : classified.defaultStep);
  const stepTotal = timeline.length > 0 ? timeline.length : 5;

  // Point de retrait éventuel dans contextData
  let pickupPoint = null;
  const rp = shipment.contextData?.removalPoint;
  if (rp && (rp.name || rp.idPoint)) {
    const parts = [rp.name, rp.address, rp.postalCode, rp.city].filter(Boolean);
    if (parts.length > 0) pickupPoint = parts.join(" - ");
  }

  let estimatedDelivery = shipment.deliveryDate && !isFinal ? shipment.deliveryDate : null;
  if (!estimatedDelivery && !isFinal && shipment.contextData?.deliveryChoice?.deliveryDate) {
    estimatedDelivery = shipment.contextData.deliveryChoice.deliveryDate;
  }

  const trackingUrl = buildCarrierTrackingUrl(
    carrier,
    trackingId,
    shipment.urlDetail || shipment.url
  );

  return {
    found: true,
    pending: events.length === 0,
    carrier,
    carrierLabel,
    provider: providerName,
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId,
    stepTotal,
    estimatedDelivery,
    deliveryDate: isFinal ? shipment.deliveryDate || latest?.date || null : null,
    pickupPoint,
    trackingUrl,
    events,
    timeline,
    meta: {
      productCode: shipment.productCode || null,
      geographicCoverage: shipment.contextData?.geographicCoverage || null,
      deliveryMode: shipment.contextData?.deliveryMode || null,
      entryDate: shipment.entryDate || null,
    },
  };
}

/**
 * Interroge l'API Suivi Unifié de La Poste (gère La Poste, Colissimo, Chronopost et courriers internationaux).
 */
export async function queryLaPosteSsu(trackingId) {
  // 1. Si une clé officielle Okapi La Poste est configurée, l'utiliser en priorité
  if (config.apis.laposteApiKey) {
    try {
      const okapiUrl = `${OKAPI_BASE}/${encodeURIComponent(trackingId)}?lang=fr_FR`;
      const res = await fetchWithRetry(
        okapiUrl,
        {
          headers: {
            Accept: "application/json",
            "X-Okapi-Key": config.apis.laposteApiKey,
          },
        },
        { source: "LAPOSTE_OKAPI", retries: 1, timeoutMs: 10000 }
      );
      if (res.ok) {
        const json = await res.json();
        if (json?.shipment) {
          return parseShipmentPayload(trackingId, json.shipment, "laposte_okapi");
        }
      }
    } catch (err) {
      logger.warn("LAPOSTE_OKAPI", `Fallback vers SSU public (${err.message})`);
    }
  }

  // 2. Endpoint public Suivi Unifié La Poste
  const url = `${SSU_BASE}/${encodeURIComponent(trackingId)}?lang=fr`;
  logger.debug("LAPOSTE_SSU", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        Referer: "https://www.laposte.fr/outils/suivre-vos-envois",
        "Cache-Control": "no-cache",
      },
    },
    { source: "LAPOSTE_SSU", retries: 2, timeoutMs: 12000 }
  );

  // 404 = numéro au format valide chez La Poste, mais colis pas encore scanné ("prête à prendre en charge")
  if (response.status === 404) {
    const errJson = await response.json().catch(() => null);
    const detail = errJson?.detail || errJson?.response?.returnMessage || "";
    const techMsg = errJson?.response?.technicalMessage || "";

    if (/pr[êe]te [àa] prendre en charge|confi[ée]/i.test(detail) || errJson?.response?.returnCode === 104) {
      let guessed;
      if (/\[chronopost\]/i.test(techMsg)) {
        guessed = { carrier: "chronopost", carrierLabel: "Chronopost", provider: "chronopost_ws" };
      } else if (/\[colissimo\]/i.test(techMsg)) {
        guessed = { carrier: "colissimo", carrierLabel: "Colissimo", provider: "laposte_ssu" };
      } else if (/\[courrier\]/i.test(techMsg)) {
        guessed = { carrier: "laposte", carrierLabel: "La Poste", provider: "laposte_ssu" };
      } else {
        const prefix = trackingId.slice(0, 2).toUpperCase();
        if (/^(SR|MF|XW|XY|XZ|XT|XS|XP|XH|XE|EE|EF|EG|EH|EK|EL|EM|EN|EP|EQ|ER|ES|ET|EU|EV|EW|EX|EY|EZ|SF|CH|DR|PC|JD)/.test(prefix)) {
          guessed = { carrier: "chronopost", carrierLabel: "Chronopost", provider: "chronopost_ws" };
        } else if (/^([6-9][A-Z]|CC|CE|CF|CI|CK|CM|CP|CW|CY|LA)/.test(prefix)) {
          guessed = { carrier: "colissimo", carrierLabel: "Colissimo", provider: "laposte_ssu" };
        } else {
          guessed = { carrier: "laposte", carrierLabel: "La Poste", provider: "laposte_ssu" };
        }
      }

      return {
        found: true,
        pending: true,
        carrier: guessed.carrier,
        carrierLabel: guessed.carrierLabel,
        provider: guessed.provider,
        trackingId,
        status: `En attente de prise en charge par ${guessed.carrierLabel}`,
        category: "pending",
        isFinal: false,
        stepId: 1,
        stepTotal: 5,
        estimatedDelivery: null,
        deliveryDate: null,
        pickupPoint: null,
        trackingUrl: buildCarrierTrackingUrl(guessed.carrier, trackingId),
        events: [],
        meta: { pendingDetail: detail, technicalMessage: techMsg || null },
      };
    }
    return null;
  }

  if (!response.ok) {
    // 400 / 412 = pas un numéro La Poste valide -> laisser les autres providers essayer
    if (response.status === 400 || response.status === 412) return null;
    if (response.status === 403) {
      throw new Error("Accès temporairement limité par La Poste (403)");
    }
    return null;
  }

  const data = await response.json().catch(() => null);
  const item = Array.isArray(data) ? data[0] : data;
  if (!item?.shipment) return null;

  return parseShipmentPayload(trackingId, item.shipment, "laposte_ssu");
}
