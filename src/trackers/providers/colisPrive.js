import { buildCarrierTrackingUrl } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { cleanWhitespace } from "../../utils/format.js";
import {
  buildEventHash,
  classifyStatus,
  fetchWithRetry,
  sortEventsNewestFirst,
} from "../types.js";

const COLIS_PRIVE_IFRAME_URL = "https://www.colisprive.com/moncolis/colis-iframe.aspx?lang=fr";
const COLIS_PRIVE_BASE = "https://www.colisprive.com/moncolis/";

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&eacute;/gi, "é")
    .replace(/&egrave;/gi, "è")
    .replace(/&ecirc;/gi, "ê")
    .replace(/&agrave;/gi, "à")
    .replace(/&ccedil;/gi, "ç")
    .replace(/&ocirc;/gi, "ô")
    .replace(/&ucirc;/gi, "û")
    .replace(/&ugrave;/gi, "ù")
    .replace(/&icirc;/gi, "î")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripTags(html) {
  return cleanWhitespace(
    decodeHtmlEntities(
      String(html || "")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, " ")
    )
  );
}

function parseFrenchDateToIso(dateStr, timeStr = "") {
  const m = String(dateStr || "").match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!m) return "";
  const day = m[1].padStart(2, "0");
  const month = m[2].padStart(2, "0");
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];

  const tm = String(timeStr || "").match(/(\d{1,2})[:hH](\d{2})/);
  const hh = tm ? tm[1].padStart(2, "0") : "00";
  const mm = tm ? tm[2].padStart(2, "0") : "00";
  return `${year}-${month}-${day}T${hh}:${mm}:00+01:00`;
}

function extractHiddenField(html, id) {
  const m =
    html.match(new RegExp(`id="${id}"[^>]*value="([^"]*)"`, "i")) ||
    html.match(new RegExp(`name="${id}"[^>]*value="([^"]*)"`, "i"));
  return m ? decodeHtmlEntities(m[1]) : "";
}

/**
 * Parse la page HTML detailColis.aspx renvoyée par Colis Privé.
 */
export function parseColisPriveDetailHtml(trackingId, html) {
  if (!html || /colisNonTrouve|Votre colis n['’]a pu être identifié/i.test(html)) {
    return null;
  }

  const events = [];
  const seenHashes = new Set();

  // 1. Extraire les lignes du tableau d'historique (.historiqueColis / .tableSuiviColis / .tableauEvenement / <tr>)
  const trMatches = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  for (let i = 0; i < trMatches.length; i++) {
    const rowHtml = trMatches[i][1];
    const cells = [...rowHtml.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) =>
      stripTags(c[1])
    );
    if (cells.length < 2) continue;

    // Chercher une cellule contenant une date française DD/MM/YYYY
    const dateIdx = cells.findIndex((c) => /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/.test(c));
    if (dateIdx === -1) continue;

    const dateCell = cells[dateIdx];
    const otherCells = cells.filter((_, idx) => idx !== dateIdx).filter(Boolean);
    if (otherCells.length === 0) continue;

    // Parfois l'heure est dans une cellule séparée (ex: [date, heure, libellé])
    let timeStr = dateCell;
    const labelParts = [];
    for (const part of otherCells) {
      if (/^\d{1,2}[:hH]\d{2}(?::\d{2})?$/.test(part)) {
        timeStr = part;
      } else {
        labelParts.push(part);
      }
    }

    const label = cleanWhitespace(labelParts.join(" — "));
    if (!label || label.length < 3) continue;
    if (/^(date|statut|libell[ée]|historique|étape)$/i.test(label)) continue;

    const isoDate = parseFrenchDateToIso(dateCell, timeStr);
    const hash = buildEventHash(isoDate, "", label, "");
    if (seenHashes.has(hash)) continue;
    seenHashes.add(hash);

    events.push({
      date: isoDate,
      code: "",
      label,
      location: "",
      details: [],
      _order: trMatches.length - i,
      hash,
    });
  }

  // 2. Fallback sur blocs .step-wrap / .delivery-steps-box / .item-date si la page utilise le layout moderne
  if (events.length === 0) {
    const stepBlocks = [
      ...html.matchAll(/<div[^>]*class="[^"]*(?:step-wrap|historiqueColis|tdHistoriqueColis)[^"]*"[^>]*>([\s\S]*?)<\/div>/gi),
    ];
    for (let i = 0; i < stepBlocks.length; i++) {
      const txt = stripTags(stepBlocks[i][1]);
      const dm = txt.match(/(\d{1,2}[./-]\d{1,2}[./-]\d{2,4})(?:\s*(?:à|-)?\s*(\d{1,2}[:hH]\d{2}))?/);
      if (!dm) continue;
      const label = cleanWhitespace(txt.replace(dm[0], "").replace(/^[\s\-–:|]+/, ""));
      if (!label || label.length < 3) continue;
      const isoDate = parseFrenchDateToIso(dm[1], dm[2] || "");
      const hash = buildEventHash(isoDate, "", label, "");
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      events.push({
        date: isoDate,
        code: "",
        label,
        location: "",
        details: [],
        _order: stepBlocks.length - i,
        hash,
      });
    }
  }

  // 3. Extraire le statut principal du bandeau si présent
  const statusBlockMatch =
    html.match(/<div[^>]*class="[^"]*(?:divStatut|BandeauInfoColis|bandeauTitre)[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
    html.match(/<span[^>]*id="[^"]*(?:lblStatut|Statut|Libelle)[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
  const bannerStatus = statusBlockMatch ? stripTags(statusBlockMatch[1]) : "";

  if (events.length === 0 && !bannerStatus) {
    return null;
  }

  const sortedEvents = sortEventsNewestFirst(events);
  const latest = sortedEvents[0];
  const status = latest?.label || bannerStatus || "Pris en charge par Colis Privé";
  const classified = classifyStatus(status, false, "");
  const isFinal = classified.category === "delivered";

  // Extraire une éventuelle date de livraison estimée / point relais
  let estimatedDelivery = null;
  const estMatch = html.match(/(?:livraison\s+(?:pr[ée]vue|estim[ée]e)[^<\d]{0,30})(\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/i);
  if (estMatch && !isFinal) {
    estimatedDelivery = parseFrenchDateToIso(estMatch[1]);
  }

  let pickupPoint = null;
  const relaisMatch = html.match(/(?:point\s+relais|relais\s+colis|commerce\s+relais)\s*[:\-]?\s*<[^>]*>([^<]{5,140})</i);
  if (relaisMatch) {
    pickupPoint = cleanWhitespace(decodeHtmlEntities(relaisMatch[1]));
  }

  return {
    found: true,
    pending: sortedEvents.length === 0,
    carrier: "colisprive",
    carrierLabel: "Colis Privé",
    provider: "colisprive",
    trackingId,
    status,
    category: classified.category,
    isFinal,
    stepId: classified.defaultStep,
    stepTotal: 5,
    estimatedDelivery,
    deliveryDate: isFinal ? latest?.date || null : null,
    pickupPoint,
    trackingUrl: buildCarrierTrackingUrl("colisprive", trackingId),
    events: sortedEvents,
    meta: {},
  };
}

/**
 * Interroge le suivi officiel public Colis Privé (sans clé API, via le formulaire ASP.NET officiel).
 * Nécessite le code postal destinataire (postalCode).
 */
export async function queryColisPrive(trackingId, { postalCode = null } = {}) {
  const cp = String(postalCode || "").trim();
  if (!cp) {
    logger.debug("COLIS_PRIVE", `Code postal absent pour ${trackingId}, requête ignorée.`);
    return null;
  }

  logger.debug("COLIS_PRIVE", `Interrogation Colis Privé pour ${trackingId} (CP ${cp})`);

  // 1. Récupérer le formulaire initial + jetons ASP.NET + cookie de session
  const r1 = await fetchWithRetry(
    COLIS_PRIVE_IFRAME_URL,
    {
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: "https://colisprive.fr/",
      },
    },
    { source: "COLIS_PRIVE", retries: 1, timeoutMs: 10000 }
  );

  if (!r1.ok) return null;

  const setCookies =
    typeof r1.headers.getSetCookie === "function"
      ? r1.headers.getSetCookie()
      : [r1.headers.get("set-cookie")].filter(Boolean);
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");

  const html1 = await r1.text();
  const viewState = extractHiddenField(html1, "__VIEWSTATE");
  const viewStateGen = extractHiddenField(html1, "__VIEWSTATEGENERATOR");
  const eventValidation = extractHiddenField(html1, "__EVENTVALIDATION");

  if (!viewState) return null;

  // 2. Soumettre le numéro de colis + code postal
  const formBody = new URLSearchParams({
    __EVENTTARGET: "btnValider",
    __EVENTARGUMENT: "",
    __VIEWSTATE: viewState,
    __VIEWSTATEGENERATOR: viewStateGen,
    __VIEWSTATEENCRYPTED: "",
    __EVENTVALIDATION: eventValidation,
    hdLang: "fr",
    identifiant: trackingId,
    cp,
  });

  const r2 = await fetchWithRetry(
    COLIS_PRIVE_IFRAME_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: COLIS_PRIVE_IFRAME_URL,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: formBody.toString(),
      redirect: "manual",
    },
    { source: "COLIS_PRIVE", retries: 1, timeoutMs: 12000 }
  );

  const cookies2 =
    typeof r2.headers.getSetCookie === "function"
      ? r2.headers.getSetCookie()
      : [r2.headers.get("set-cookie")].filter(Boolean);
  const allCookies = [...setCookies, ...cookies2]
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");

  let targetUrl = r2.headers.get("location");
  const html2 = await r2.text();

  if (!targetUrl) {
    const loadMatch = html2.match(/LoadColis\(\s*['"]([^'"]+)['"]\s*\)/i);
    if (loadMatch) {
      targetUrl = loadMatch[1];
    }
  }

  // Si aucune redirection vers detailColis -> non trouvé (ou mauvais CP)
  if (!targetUrl) {
    return null;
  }

  const fullDetailUrl = targetUrl.startsWith("http")
    ? targetUrl
    : new URL(targetUrl, COLIS_PRIVE_BASE).toString();

  // 3. Charger la page de détail du colis avec la session
  const r3 = await fetchWithRetry(
    fullDetailUrl,
    {
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: COLIS_PRIVE_IFRAME_URL,
        ...(allCookies ? { Cookie: allCookies } : {}),
      },
    },
    { source: "COLIS_PRIVE", retries: 1, timeoutMs: 12000 }
  );

  if (!r3.ok) return null;
  const detailHtml = await r3.text();

  const parsed = parseColisPriveDetailHtml(trackingId, detailHtml);
  if (parsed) {
    parsed.trackingUrl = fullDetailUrl;
    parsed.meta = { ...(parsed.meta || {}), postalCode: cp };
  }
  return parsed;
}
