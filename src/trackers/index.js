import { config, getCarrierMeta, buildCarrierTrackingUrl } from "../config.js";
import { logger } from "../utils/logger.js";
import { classifyTrackingNumber, normalizeTrackingId } from "./detector.js";
import { queryChronopostWs } from "./providers/chronopostWs.js";
import { queryLaPosteSsu } from "./providers/laposteSsu.js";
import { queryColisPrive } from "./providers/colisPrive.js";
import { queryGls } from "./providers/gls.js";
import { queryCainiao } from "./providers/cainiao.js";
import { queryBpost } from "./providers/bpost.js";
import { queryPostNl } from "./providers/postnl.js";
import { queryDhlApi } from "./providers/dhlApi.js";
import { queryTrack17Api } from "./providers/track17Api.js";

const PROVIDERS = {
  chronopost_ws: queryChronopostWs,
  laposte_ssu: queryLaPosteSsu,
  laposte_okapi: queryLaPosteSsu,
  colisprive: queryColisPrive,
  gls: queryGls,
  cainiao: queryCainiao,
  bpost: queryBpost,
  postnl: queryPostNl,
  dhl_api: queryDhlApi,
  track17: queryTrack17Api,
};

/**
 * Retourne le provider principal à utiliser lorsqu'un utilisateur sélectionne manuellement un transporteur.
 */
export function getDefaultProviderForCarrier(carrierId) {
  switch ((carrierId || "").toLowerCase()) {
    case "chronopost":
      return "chronopost_ws";
    case "colissimo":
    case "laposte":
      return "laposte_ssu";
    case "colisprive":
      return "colisprive";
    case "gls":
      return "gls";
    case "cainiao":
      return "cainiao";
    case "bpost":
      return "bpost";
    case "postnl":
      return "postnl";
    case "dhl":
      return config.apis.dhlApiKey ? "dhl_api" : config.apis.track17ApiKey ? "track17" : "pending_auto";
    default:
      return config.apis.track17ApiKey ? "track17" : "pending_auto";
  }
}

/**
 * Fusionne Chronopost WS (lieux précis, points relais, commentaires) avec La Poste SSU (timeline officielle, isFinal, deliveryDate).
 */
function mergeChronopostData(wsData, ssuData) {
  if (!wsData) return ssuData;
  if (!ssuData) return wsData;

  return {
    ...wsData,
    carrier: "chronopost",
    carrierLabel: "Chronopost",
    provider: "chronopost_ws",
    isFinal: wsData.isFinal || ssuData.isFinal,
    stepId: Math.max(wsData.stepId || 0, ssuData.stepId || 0),
    stepTotal: ssuData.stepTotal || wsData.stepTotal || 5,
    deliveryDate: wsData.deliveryDate || ssuData.deliveryDate || null,
    estimatedDelivery: wsData.estimatedDelivery || ssuData.estimatedDelivery || null,
    pickupPoint: wsData.pickupPoint || ssuData.pickupPoint || null,
    trackingUrl: ssuData.trackingUrl || wsData.trackingUrl,
    timeline: ssuData.timeline || [],
    meta: {
      ...(ssuData.meta || {}),
      ...(wsData.meta || {}),
    },
  };
}

/**
 * Construit un résultat "en attente" propre lorsqu'un transporteur est forcé manuellement mais pas encore scanné.
 */
export function buildForcedPendingResult(trackingId, carrierId, provider, extraNote = null) {
  const meta = getCarrierMeta(carrierId);
  return {
    found: true,
    pending: true,
    carrier: meta.id,
    carrierLabel: meta.name,
    provider: provider || getDefaultProviderForCarrier(meta.id),
    trackingId,
    status: extraNote || `En attente de prise en charge par ${meta.name}`,
    category: "pending",
    isFinal: false,
    stepId: 1,
    stepTotal: 5,
    estimatedDelivery: null,
    deliveryDate: null,
    pickupPoint: null,
    trackingUrl: buildCarrierTrackingUrl(meta.id, trackingId),
    events: [],
    meta: {},
  };
}

/**
 * Suit un colis en forçant un transporteur spécifique (utile si l'utilisateur corrige ou choisit le transporteur).
 */
export async function trackWithForcedCarrier(rawTrackingId, carrierId, { postalCode = null } = {}) {
  const id = normalizeTrackingId(rawTrackingId);
  const carrier = (carrierId || "unknown").toLowerCase();
  const provider = getDefaultProviderForCarrier(carrier);

  if (carrier === "chronopost") {
    const [wsRes, ssuRes] = await Promise.allSettled([
      queryChronopostWs(id),
      queryLaPosteSsu(id),
    ]);
    const ws = wsRes.status === "fulfilled" ? wsRes.value : null;
    const ssu = ssuRes.status === "fulfilled" ? ssuRes.value : null;
    const merged = mergeChronopostData(ws, ssu);
    if (merged) {
      merged.carrier = "chronopost";
      merged.carrierLabel = "Chronopost";
      merged.trackingUrl = buildCarrierTrackingUrl("chronopost", id, merged.trackingUrl);
      return merged;
    }
    return buildForcedPendingResult(id, "chronopost", "chronopost_ws");
  }

  if (carrier === "colisprive") {
    if (!postalCode) {
      return buildForcedPendingResult(
        id,
        "colisprive",
        "colisprive",
        "Colis Privé — code postal requis pour interroger le suivi (clique sur 📮 Code postal ou tape `cp 75001`)"
      );
    }
    const res = await queryColisPrive(id, { postalCode }).catch((err) => {
      logger.warn("COLIS_PRIVE", `Erreur suivi ${id}: ${err.message}`);
      return null;
    });
    if (res) return res;
    if (config.apis.track17ApiKey) {
      const t17 = await queryTrack17Api(id).catch(() => null);
      if (t17) {
        t17.carrier = "colisprive";
        t17.carrierLabel = "Colis Privé";
        return t17;
      }
    }
    return buildForcedPendingResult(
      id,
      "colisprive",
      "colisprive",
      `En attente de prise en charge par Colis Privé (CP ${postalCode})`
    );
  }

  const fn = PROVIDERS[provider];
  if (fn && provider !== "pending_auto") {
    const res = await fn(id, { postalCode }).catch((err) => {
      logger.warn("TRACKER", `Erreur suivi forcé ${carrier} (${provider}): ${err.message}`);
      return null;
    });
    if (res) {
      const meta = getCarrierMeta(carrier);
      res.carrier = meta.id;
      res.carrierLabel = meta.name;
      res.trackingUrl = buildCarrierTrackingUrl(meta.id, id, res.trackingUrl);
      return res;
    }
  }

  return buildForcedPendingResult(id, carrier, provider);
}

/**
 * Suit un colis connu en interrogeant directement son provider enregistré (avec enrichissement Chronopost).
 */
export async function trackKnownPackage(
  trackingId,
  provider,
  carrier = null,
  { postalCode = null, carrierLocked = false } = {}
) {
  const id = normalizeTrackingId(trackingId);

  // Si l'utilisateur a manuellement verrouillé un transporteur, respecter son choix !
  if (carrierLocked && carrier && carrier !== "unknown") {
    return trackWithForcedCarrier(id, carrier, { postalCode });
  }

  // Si c'était en attente auto-détection, relancer la détection complète
  if (!provider || provider === "pending_auto") {
    return detectAndTrack(id, { postalCode });
  }

  // Cas Chronopost : interroger WS + SSU en parallèle pour obtenir le meilleur des deux mondes
  if (carrier === "chronopost" || provider === "chronopost_ws") {
    const [wsRes, ssuRes] = await Promise.allSettled([
      queryChronopostWs(id),
      queryLaPosteSsu(id),
    ]);
    const ws = wsRes.status === "fulfilled" ? wsRes.value : null;
    const ssu = ssuRes.status === "fulfilled" ? ssuRes.value : null;
    const merged = mergeChronopostData(ws, ssu);
    if (merged) return merged;

    if (wsRes.status === "rejected") throw wsRes.reason;
    if (ssuRes.status === "rejected") throw ssuRes.reason;
  }

  const fn = PROVIDERS[provider];
  if (fn) {
    const res = await fn(id, { postalCode });
    if (res) {
      if (res.carrier === "chronopost" && !res.pending && provider !== "chronopost_ws") {
        const ws = await queryChronopostWs(id).catch(() => null);
        return mergeChronopostData(ws, res);
      }
      return res;
    }
  }

  // Fallback : redétection complète au cas où le colis a changé de transporteur (ex: Cainiao -> La Poste)
  return detectAndTrack(id, { postalCode });
}

/**
 * Détecte automatiquement le transporteur d'un numéro de suivi en combinant analyse de format + interrogation live des APIs.
 */
export async function detectAndTrack(rawTrackingId, { postalCode = null } = {}) {
  const classification = classifyTrackingNumber(rawTrackingId);
  const { trackingId, providerOrder, bestGuess, guesses } = classification;

  logger.info(
    "TRACKER",
    `Auto-détection pour ${trackingId} (candidat motif: ${bestGuess?.carrier || "aucun"}${postalCode ? `, CP: ${postalCode}` : ""})`
  );

  let pendingCandidate = null;
  const errors = [];

  for (const providerKey of providerOrder) {
    if (providerKey === "dhl_api" && !config.apis.dhlApiKey) continue;
    if (providerKey === "track17" && !config.apis.track17ApiKey) continue;
    if (providerKey === "colisprive" && !postalCode) continue;

    const fn = PROVIDERS[providerKey];
    if (!fn) continue;

    try {
      const result = await fn(trackingId, { postalCode });
      if (!result) continue;

      if (result.pending) {
        if (!pendingCandidate) pendingCandidate = result;
        continue;
      }

      if (result.carrier === "chronopost") {
        if (providerKey === "chronopost_ws") {
          const ssu = await queryLaPosteSsu(trackingId).catch(() => null);
          return mergeChronopostData(result, ssu);
        } else if (providerKey === "laposte_ssu" || providerKey === "laposte_okapi") {
          const ws = await queryChronopostWs(trackingId).catch(() => null);
          return mergeChronopostData(ws, result);
        }
      }

      logger.info(
        "TRACKER",
        `Trouvé ! ${trackingId} → ${result.carrierLabel} via ${result.provider} (${result.events.length} étapes)`
      );
      return result;
    } catch (err) {
      logger.warn("TRACKER", `Erreur provider ${providerKey} pour ${trackingId}: ${err.message}`);
      errors.push({ provider: providerKey, error: err.message });
    }
  }

  if (pendingCandidate) {
    logger.info("TRACKER", `${trackingId} reconnu en attente par ${pendingCandidate.carrierLabel}`);
    return pendingCandidate;
  }

  const guessedCarrier = bestGuess?.carrier || "unknown";
  const guessedMeta = getCarrierMeta(guessedCarrier);

  return {
    found: false,
    pending: false,
    trackingId,
    guessedCarrier,
    guessedCarrierLabel: guessedMeta.name,
    guessedReason: bestGuess?.reason || null,
    guessedNeedsPostalCode: Boolean(guessedMeta.needsPostalCode && !postalCode),
    guessedLiveSupported:
      guessedMeta.liveKeyless ||
      (guessedCarrier === "dhl" && Boolean(config.apis.dhlApiKey)) ||
      Boolean(config.apis.track17ApiKey),
    allGuesses: guesses,
    trackingUrl: buildCarrierTrackingUrl(guessedCarrier, trackingId),
    errors,
  };
}
