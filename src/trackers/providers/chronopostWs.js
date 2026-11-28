import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const CHRONOPOST_WS_URL =
  "https://ws.chronopost.fr/tracking-cxf/TrackingServiceWS/trackSkybillV2";

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function getTagValue(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? decodeXmlEntities(cleanWhitespace(m[1])) : "";
}

function parseFrDateToIso(str) {
  const m = String(str || "").trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm}-${dd}T12:00:00+01:00`;
}

export function parseChronopostEventsFromXml(xml) {
  const eventBlocks = [...xml.matchAll(/<events>([\s\S]*?)<\/events>/gi)];
  const parsed = [];
  let pickupPoint = null;
  let companionParcel = null;
  let parcelRank = null;
  let deliveryType = null;
  let deliveryInstruction = null;
  let rescheduledDate = null;
  let deliverySlot = null;
  let coldChain = null;
  let senderName = null;

  for (let i = 0; i < eventBlocks.length; i++) {
    const block = eventBlocks[i][1];
    const code = getTagValue(block, "code");
    const date = getTagValue(block, "eventDate");
    const label = getTagValue(block, "eventLabel");
    const officeLabel = getTagValue(block, "officeLabel");
    const zipCode = getTagValue(block, "zipCode");
    const highPriority = getTagValue(block, "highPriority") === "true";

    if (
      !senderName &&
      (code.toUpperCase() === "DC" || /pr[ée]paration chez l'exp[ée]diteur/i.test(label)) &&
      officeLabel &&
      !/chronopost|agence|hub|plateforme|centre|tri/i.test(officeLabel)
    ) {
      senderName = officeLabel;
    }

    // Extraire les paires infoCompList
    const details = [];
    let evtInstruction = null;
    let evtRescheduleDate = null;
    const infoBlocks = [...block.matchAll(/<infoCompList>([\s\S]*?)<\/infoCompList>/gi)];
    for (const ib of infoBlocks) {
      const name = getTagValue(ib[1], "name");
      const value = getTagValue(ib[1], "value");
      if (!name || !value) continue;

      const lower = name.toLowerCase();
      if (lower.includes("point de livraison") || lower.includes("point de retrait")) {
        pickupPoint = value;
      } else if (lower.includes("suiveur")) {
        companionParcel = value;
      } else if (lower === "rang") {
        parcelRank = value;
      } else if (lower.includes("type de livraison")) {
        deliveryType = value;
      } else if (lower.includes("instruction choisie")) {
        deliveryInstruction = value;
        evtInstruction = value;
      } else if (lower.includes("date de relivraison") || lower.includes("date prévue")) {
        rescheduledDate = value;
        evtRescheduleDate = value;
      } else if (lower.includes("créneau") || lower.includes("creneau") || lower.includes("tranche horaire")) {
        deliverySlot = value;
        details.unshift(`Créneau : ${value}`);
      } else if (lower.includes("type de froid")) {
        if (!/ambiant/i.test(value)) {
          coldChain = value;
        }
      }

      if (lower === "commentaire") {
        details.unshift(value);
      } else if (lower === "type du message") {
        details.push(value);
      } else if (lower === "média utilisé") {
        details.unshift(`Notification : ${value}`);
      } else if (lower.includes("point de proximité")) {
        details.push(value);
      }
    }

    if (evtInstruction) {
      const suffix = evtRescheduleDate ? ` (${evtRescheduleDate})` : "";
      details.unshift(`${evtInstruction}${suffix}`);
    } else if (evtRescheduleDate) {
      details.push(`Relivraison prévue le ${evtRescheduleDate}`);
    }

    let location = officeLabel;
    if (zipCode && location && !location.includes(zipCode)) {
      location = `${location} (${zipCode})`;
    } else if (!location && zipCode) {
      location = zipCode;
    }

    parsed.push({
      date,
      code,
      label: label || "Événement Chronopost",
      location: location || "",
      details,
      highPriority,
      _order: i,
      hash: buildEventHash(date, code, label, location),
    });
  }

  return {
    events: sortEventsNewestFirst(parsed),
    pickupPoint,
    meta: {
      companionParcel,
      parcelRank,
      deliveryType,
      deliveryInstruction,
      rescheduledDate,
      deliverySlot,
      coldChain,
      senderName,
    },
  };
}

/**
 * Interroge le service SOAP/XML officiel de Chronopost (gratuit, sans clé, riche en lieux & détails).
 */
export async function queryChronopostWs(trackingId) {
  const url = `${CHRONOPOST_WS_URL}?language=fr_FR&skybillNumber=${encodeURIComponent(trackingId)}`;
  logger.debug("CHRONOPOST_WS", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    { headers: { Accept: "application/xml, text/xml, */*" } },
    { source: "CHRONOPOST_WS", retries: 2, timeoutMs: 10000 }
  );

  if (!response.ok) {
    logger.debug("CHRONOPOST_WS", `HTTP ${response.status} pour ${trackingId}`);
    return null;
  }

  const xml = await response.text();
  if (!xml.includes("<events>")) {
    return null;
  }

  const { events, pickupPoint, meta } = parseChronopostEventsFromXml(xml);
  if (events.length === 0) return null;

  const latest = events[0];
  const isDelivered =
    events.some((e) => ["D", "DL", "DI1"].includes(e.code.toUpperCase())) ||
    /\b(livraison effectu[ée]e|livr[ée])\b/i.test(latest.label);

  const classified = classifyStatus(latest.label, isDelivered, latest.code);

  // Déduire une date de livraison si livré
  const deliveryEvt = isDelivered
    ? events.find((e) => ["D", "DL", "DI1"].includes(e.code.toUpperCase())) || latest
    : null;

  // Chercher une mention de date prévue dans les labels ("Livraison prévue ...") ou date de relivraison
  let estimatedDelivery = null;
  if (!isDelivered) {
    const estEvt = events.find((e) => /livraison pr[ée]vue/i.test(e.label));
    if (estEvt) {
      estimatedDelivery = estEvt.label;
    } else if (meta.rescheduledDate) {
      estimatedDelivery = parseFrDateToIso(meta.rescheduledDate) || meta.rescheduledDate;
    }
  }

  return {
    found: true,
    pending: false,
    carrier: "chronopost",
    carrierLabel: "Chronopost",
    provider: "chronopost_ws",
    trackingId,
    status: latest.label,
    category: classified.category,
    isFinal: isDelivered,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery,
    deliveryDate: deliveryEvt?.date || null,
    pickupPoint,
    trackingUrl: buildCarrierTrackingUrl("chronopost", trackingId),
    events,
    meta,
  };
}
