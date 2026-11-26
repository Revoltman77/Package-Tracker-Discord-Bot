import { createHash } from "node:crypto";
import { logger } from "../utils/logger.js";
import { cleanWhitespace } from "../utils/format.js";

export const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.5",
};

export function buildEventHash(date, code, label, location = "") {
  const normalizedDate = date ? String(date).slice(0, 16) : "";
  const normalizedCode = cleanWhitespace(code).toUpperCase();
  const normalizedLabel = cleanWhitespace(label).toLowerCase();
  const normalizedLoc = cleanWhitespace(location).toLowerCase();
  return createHash("sha1")
    .update(`${normalizedDate}|${normalizedCode}|${normalizedLabel}|${normalizedLoc}`)
    .digest("hex")
    .slice(0, 20);
}

export const CATEGORY_META = {
  pending: { emoji: "⏳", labelFr: "En attente de prise en charge", colorHex: "#94A3B8", colorInt: 0x94a3b8, defaultStep: 1 },
  info_received: { emoji: "📋", labelFr: "En préparation", colorHex: "#60A5FA", colorInt: 0x60a5fa, defaultStep: 1 },
  in_transit: { emoji: "🚚", labelFr: "En cours d'acheminement", colorHex: "#F59E0B", colorInt: 0xf59e0b, defaultStep: 3 },
  out_for_delivery: { emoji: "🛵", labelFr: "En cours de livraison", colorHex: "#38BDF8", colorInt: 0x38bdf8, defaultStep: 4 },
  pickup_ready: { emoji: "🏪", labelFr: "Disponible en point relais", colorHex: "#A855F7", colorInt: 0xa855f7, defaultStep: 4 },
  delivered: { emoji: "✅", labelFr: "Livré", colorHex: "#22C55E", colorInt: 0x22c55e, defaultStep: 5 },
  exception: { emoji: "⚠️", labelFr: "Incident / Alerte", colorHex: "#EF4444", colorInt: 0xef4444, defaultStep: 3 },
};

export function classifyStatus(statusText = "", isFinal = false, code = "") {
  const s = cleanWhitespace(statusText).toLowerCase();
  const c = cleanWhitespace(code).toUpperCase();

  if (
    isFinal ||
    c === "DI1" ||
    c === "D" ||
    c === "DL" ||
    /\b(livr[ée]|livraison effectu[ée]e|delivered|remis au destinataire|distribu[ée]|retir[ée] par le destinataire)\b/i.test(s)
  ) {
    // Attention aux faux positifs ("livraison prévue", "en cours de livraison", "echec de livraison")
    if (
      !/en cours de livraison|livraison pr[ée]vue|livraison estim[ée]e|[ée]chec|impossible|non livr|refus|retour/i.test(s) ||
      isFinal
    ) {
      return { category: "delivered", ...CATEGORY_META.delivered };
    }
  }

  if (
    /\b(incident|anomalie|erreur|[ée]chec|absent|avis[ée]|refus[ée]|retour [àa] l'exp[ée]diteur|return|failed|exception|endommag|perdu|retard|bloqu[ée]|douane.*retenu|probl[èe]me)\b/i.test(s)
  ) {
    return { category: "exception", ...CATEGORY_META.exception };
  }

  if (
    c === "AG1" ||
    c === "AB" ||
    /\b(mis [àa] disposition|disponible au point|point de retrait|point relais|consigne|locker|ready for pickup|awaiting collection|bureau de poste.*disponible)\b/i.test(s)
  ) {
    return { category: "pickup_ready", ...CATEGORY_META.pickup_ready };
  }

  if (
    c === "MD1" ||
    c === "TA" ||
    c === "RB" ||
    /\b(en cours de livraison|out for delivery|avec le livreur|tourn[ée]e de livraison|livraison aujourd|livreur)\b/i.test(s)
  ) {
    return { category: "out_for_delivery", ...CATEGORY_META.out_for_delivery };
  }

  if (
    /\b(pr[êe]t[e]? [àa] prendre en charge|aucune information|en attente|waiting|pending)\b/i.test(s)
  ) {
    return { category: "pending", ...CATEGORY_META.pending };
  }

  if (
    c === "DR1" ||
    c === "DC" ||
    /\b(pr[ée]paration chez l'exp[ée]diteur|donn[ée]es re[çc]ues|[ée]tiquette cr[ée][ée]e|order created|info received|exp[ée]dition annonc[ée]e)\b/i.test(s)
  ) {
    return { category: "info_received", ...CATEGORY_META.info_received };
  }

  return { category: "in_transit", ...CATEGORY_META.in_transit };
}

export function sortEventsNewestFirst(events) {
  return [...events].sort((a, b) => {
    const ta = a.date ? new Date(a.date).getTime() : 0;
    const tb = b.date ? new Date(b.date).getTime() : 0;
    if (tb !== ta) return tb - ta;
    return (b._order || 0) - (a._order || 0);
  });
}

export async function fetchWithRetry(url, options = {}, { source = "HTTP", retries = 2, timeoutMs = 12000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          ...DEFAULT_HEADERS,
          ...(options.headers || {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
      if (retryable && attempt <= retries) {
        const delay = 1000 * attempt + Math.floor(Math.random() * 400);
        logger.warn(source, `HTTP ${response.status} (tentative ${attempt}/${retries + 1}), retry dans ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      return response;
    } catch (err) {
      lastError = err;
      if (attempt <= retries) {
        const delay = 900 * attempt;
        logger.warn(source, `Erreur réseau (${err.message}), retry dans ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
    }
  }
  throw lastError || new Error("Requête échouée");
}
