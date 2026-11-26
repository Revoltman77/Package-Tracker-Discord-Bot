import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const CAINIAO_ENDPOINT = "https://global.cainiao.com/global/detail.json";

/**
 * Interroge l'API publique Cainiao Global (AliExpress, Temu, Shein, Yanwen, SunYou, China Post, 4PX...).
 */
export async function queryCainiao(trackingId) {
  const url = `${CAINIAO_ENDPOINT}?mailNos=${encodeURIComponent(trackingId)}&lang=fr-FR&language=fr-FR`;
  logger.debug("CAINIAO", `GET ${url}`);

  const response = await fetchWithRetry(
    url,
    {
      headers: {
        Referer: "https://global.cainiao.com/",
      },
    },
    { source: "CAINIAO", retries: 1, timeoutMs: 10000 }
  );

  if (!response.ok) return null;

  const data = await response.json().catch(() => null);
  const item = data?.module?.[0];
  if (!item) return null;

  const rawDetails = [
    ...(Array.isArray(item.detailList) ? item.detailList : []),
    ...(Array.isArray(item.section2?.detailList) ? item.section2.detailList : []),
    ...(Array.isArray(item.section1?.detailList) ? item.section1.detailList : []),
  ];

  // Dédupliquer si section1/section2 recoupent detailList
  const seenKey = new Set();
  const eventsList = [];
  for (let i = 0; i < rawDetails.length; i++) {
    const evt = rawDetails[i];
    const date = evt.time
      ? new Date(Number(evt.time)).toISOString()
      : evt.timeStr || "";
    const label = cleanWhitespace(evt.desc || evt.standerdDesc || "");
    if (!label) continue;
    const location = cleanWhitespace(evt.place || evt.city || "");
    const code = evt.actionCode || "";
    const hash = buildEventHash(date, code, label, location);
    if (seenKey.has(hash)) continue;
    seenKey.add(hash);

    eventsList.push({
      date,
      code,
      label,
      location,
      details: [],
      _order: rawDetails.length - i,
      hash,
    });
  }

  if (eventsList.length === 0) return null;

  const events = sortEventsNewestFirst(eventsList);
  const latest = events[0];
  const rawStatus = String(item.status || "").toUpperCase();
  const isFinal =
    rawStatus === "SIGNIN" ||
    rawStatus === "DELIVERED" ||
    /delivered|livr[ée]/i.test(item.statusDesc || "");

  const status = cleanWhitespace(item.statusDesc || latest.label);
  const classified = classifyStatus(status, isFinal, rawStatus);

  const carrierParts = [item.originCpName, item.destCpName].filter(Boolean);
  const uniqueNames = [...new Set(carrierParts)];
  const carrierLabel =
    uniqueNames.length > 0 ? uniqueNames.join(" → ") : "Cainiao / International";

  return {
    found: true,
    pending: false,
    carrier: "cainiao",
    carrierLabel,
    provider: "cainiao",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery: item.eta || null,
    deliveryDate: isFinal ? latest?.date || null : null,
    pickupPoint: null,
    trackingUrl: buildCarrierTrackingUrl("cainiao", trackingId),
    events,
    meta: {
      originCountry: item.originCountry || null,
      destCountry: item.destCountry || null,
      destCpName: item.destCpName || null,
      realMailNo: item.realMailNo || null,
    },
  };
}
