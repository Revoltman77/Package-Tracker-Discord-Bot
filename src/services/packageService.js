import {
  archivePackage,
  createPackage,
  findActivePackage,
  getEvents,
  getPackageById,
  getUserDefaultPostalCode,
  insertNewEvents,
  markPackageCollected,
  recordPackageError,
  setPackagePickupCode,
  setUserDefaultPostalCode,
  updatePackageState,
} from "../database.js";
import { buildCarrierTrackingUrl, CARRIERS, config, getCarrierMeta } from "../config.js";
import {
  detectAndTrack,
  getDefaultProviderForCarrier,
  trackKnownPackage,
  trackWithForcedCarrier,
} from "../trackers/index.js";
import { normalizeTrackingId } from "../trackers/detector.js";
import { computePackageDiff } from "./diffEngine.js";
import { generateTrackingCard } from "./cardGenerator.js";
import { buildRouteForTracking } from "./geoService.js";
import { logger } from "../utils/logger.js";

const CARRIER_ALIASES = {
  chrono: "chronopost",
  chronopost: "chronopost",
  chronoposte: "chronopost",
  colissimo: "colissimo",
  laposte: "laposte",
  poste: "laposte",
  courrier: "laposte",
  lettre: "laposte",
  colisprive: "colisprive",
  colisprivee: "colisprive",
  cp: "colisprive",
  gls: "gls",
  cainiao: "cainiao",
  aliexpress: "cainiao",
  temu: "cainiao",
  shein: "cainiao",
  bpost: "bpost",
  postnl: "postnl",
  mondialrelay: "mondialrelay",
  mondial: "mondialrelay",
  mr: "mondialrelay",
  dpd: "dpd",
  dhl: "dhl",
  ups: "ups",
  fedex: "fedex",
  relaiscolis: "relaiscolis",
  vinted: "vintedgo",
  vintedgo: "vintedgo",
  amazon: "amazon",
};

export function resolveCarrierAlias(input) {
  const key = String(input || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
  if (CARRIER_ALIASES[key]) return CARRIER_ALIASES[key];
  if (CARRIERS[key]) return key;
  return null;
}

export async function buildCardSafe(
  trackingData,
  packageName = null,
  { pickupCode = null, allowGeoNetwork = true } = {}
) {
  try {
    let route = null;
    if (config.enableRouteMap && Array.isArray(trackingData?.events) && trackingData.events.length > 0) {
      route = await buildRouteForTracking(trackingData, { allowNetwork: allowGeoNetwork }).catch(() => null);
    }
    return await generateTrackingCard(trackingData, packageName, { route, pickupCode });
  } catch (err) {
    logger.error("CARD", `Erreur génération image pour ${trackingData?.trackingId}`, err);
    return null;
  }
}

/**
 * Reconstruit un objet trackingData exploitable depuis la base de données (pour affichage rapide sans requêter l'API).
 */
export function buildTrackingDataFromDb(pkg) {
  const dbEvents = getEvents(pkg.id);
  const events = dbEvents.map((e) => {
    let details = [];
    if (e.details) {
      try {
        const parsed = JSON.parse(e.details);
        details = Array.isArray(parsed) ? parsed : [String(parsed)];
      } catch {
        details = [String(e.details)];
      }
    }
    return {
      date: e.event_date || "",
      code: e.code || "",
      label: e.label,
      location: e.location || "",
      details,
      hash: e.event_hash,
    };
  });

  let meta = {};
  if (pkg.extra_meta) {
    try {
      meta = JSON.parse(pkg.extra_meta);
    } catch {
      meta = {};
    }
  }
  if (pkg.postal_code && !meta.postalCode) {
    meta.postalCode = pkg.postal_code;
  }

  return {
    found: true,
    pending: events.length === 0,
    carrier: pkg.carrier,
    carrierLabel: pkg.carrier_label || getCarrierMeta(pkg.carrier).name,
    provider: pkg.provider,
    trackingId: pkg.tracking_id,
    status: pkg.last_status || "En attente",
    category: pkg.last_category || (events.length === 0 ? "pending" : "in_transit"),
    isFinal: pkg.status === "delivered",
    stepId: pkg.last_step_id || 1,
    stepTotal: pkg.last_step_total || 5,
    estimatedDelivery: pkg.last_estimated_delivery || null,
    deliveryDate: pkg.delivered_at || null,
    pickupPoint: pkg.last_pickup_point || null,
    trackingUrl: buildCarrierTrackingUrl(pkg.carrier, pkg.tracking_id, pkg.tracking_url),
    events,
    meta,
  };
}

/**
 * Détecte automatiquement (ou force) un colis, l'enregistre en base, et génère sa carte visuelle.
 */
export async function registerPackageForUser(
  userId,
  rawTrackingId,
  { name = null, carrier = null, postalCode = null, pickupCode = null, source = "manual" } = {}
) {
  const trackingId = normalizeTrackingId(rawTrackingId);
  const effectivePostalCode = postalCode || getUserDefaultPostalCode(userId);

  // Déjà suivi activement ? On actualise et on renvoie son état à jour
  const existing = findActivePackage(userId, trackingId);
  if (existing) {
    if (pickupCode && existing.pickup_code !== pickupCode) {
      setPackagePickupCode(existing.id, pickupCode);
      existing.pickup_code = pickupCode;
    }
    // Si un transporteur explicite a été demandé, l'appliquer
    if (carrier && carrier !== "auto" && carrier !== existing.carrier) {
      const changed = await changePackageCarrier(existing, carrier, {
        postalCode: postalCode || existing.postal_code,
      });
      return {
        outcome: "already_tracked",
        pkg: changed.pkg,
        trackingData: changed.trackingData,
        changes: null,
        cardBuffer: changed.cardBuffer,
      };
    }

    const refreshed = await refreshPackage(existing).catch(() => null);
    if (refreshed) {
      const cardBuffer = await buildCardSafe(refreshed.trackingData, refreshed.pkg.name, {
        pickupCode: refreshed.pkg.pickup_code,
      });
      return {
        outcome: "already_tracked",
        pkg: refreshed.pkg,
        trackingData: refreshed.trackingData,
        changes: refreshed.changes,
        cardBuffer,
      };
    }
    const cached = buildTrackingDataFromDb(existing);
    const cardBuffer = await buildCardSafe(cached, existing.name, {
      pickupCode: existing.pickup_code,
    });
    return {
      outcome: "already_tracked",
      pkg: existing,
      trackingData: cached,
      changes: null,
      cardBuffer,
    };
  }

  let detection;
  let carrierLocked = false;

  if (carrier && carrier !== "auto") {
    carrierLocked = true;
    detection = await trackWithForcedCarrier(trackingId, carrier, {
      postalCode: effectivePostalCode,
    });
  } else {
    detection = await detectAndTrack(trackingId, { postalCode: effectivePostalCode });
  }

  if (!detection.found) {
    return {
      outcome: "not_found",
      detection,
      requestedName: name,
      requestedPostalCode: postalCode,
    };
  }

  const autoSender = detection.meta?.senderName || null;
  const effectiveName = name || autoSender || null;
  const latestEventDate = detection.events?.[0]?.date || null;
  const initialStatus = detection.isFinal ? "delivered" : "active";
  const pkg = createPackage({
    userId,
    trackingId: detection.trackingId,
    carrier: detection.carrier,
    carrierLabel: detection.carrierLabel,
    provider: detection.provider,
    name: effectiveName,
    postalCode: postalCode || (detection.carrier === "colisprive" ? effectivePostalCode : null),
    carrierLocked,
    pickupCode,
    pickupReadyAt: detection.category === "pickup_ready" ? new Date().toISOString() : null,
    lastEventAt: latestEventDate,
    autoSender,
    source,
    status: initialStatus,
    lastStatus: detection.status,
    lastCategory: detection.category,
    lastStepId: detection.stepId,
    lastStepTotal: detection.stepTotal,
    lastEstimatedDelivery: detection.estimatedDelivery,
    lastPickupPoint: detection.pickupPoint,
    trackingUrl: detection.trackingUrl,
    extraMeta: detection.meta,
    deliveredAt: detection.isFinal ? detection.deliveryDate || new Date().toISOString() : null,
  });

  insertNewEvents(pkg.id, detection.events || []);

  const cardBuffer = await buildCardSafe(detection, pkg.name, { pickupCode: pkg.pickup_code });
  return {
    outcome: "added",
    pkg,
    trackingData: detection,
    cardBuffer,
  };
}

/**
 * Modifie le transporteur (et éventuellement le code postal) d'un colis existant puis relance immédiatement le suivi.
 */
export async function changePackageCarrier(
  pkg,
  newCarrierId,
  { postalCode = null, saveAsDefaultPostal = false } = {}
) {
  const carrierMeta = getCarrierMeta(newCarrierId);
  const provider = getDefaultProviderForCarrier(carrierMeta.id);

  let effectiveCp = postalCode || pkg.postal_code || getUserDefaultPostalCode(pkg.user_id);
  if (postalCode) {
    effectiveCp = String(postalCode).trim();
    if (saveAsDefaultPostal || !getUserDefaultPostalCode(pkg.user_id)) {
      setUserDefaultPostalCode(pkg.user_id, effectiveCp);
    }
  }

  const fresh = await trackWithForcedCarrier(pkg.tracking_id, carrierMeta.id, {
    postalCode: effectiveCp,
  });

  const newEvents = insertNewEvents(pkg.id, fresh.events || []);

  const patch = {
    carrier: carrierMeta.id,
    carrierLabel: fresh.carrierLabel || carrierMeta.name,
    provider: fresh.provider || provider,
    postalCode: postalCode || pkg.postal_code || (carrierMeta.id === "colisprive" ? effectiveCp : null),
    carrierLocked: 1,
    lastStatus: fresh.status,
    lastCategory: fresh.category,
    lastStepId: fresh.stepId,
    lastStepTotal: fresh.stepTotal,
    lastEstimatedDelivery: fresh.estimatedDelivery || pkg.last_estimated_delivery,
    lastPickupPoint: fresh.pickupPoint || pkg.last_pickup_point,
    trackingUrl: fresh.trackingUrl || buildCarrierTrackingUrl(carrierMeta.id, pkg.tracking_id),
    extraMeta: fresh.meta || null,
    consecutiveErrors: 0,
    lastError: null,
  };

  if (fresh.isFinal) {
    patch.status = "delivered";
    patch.deliveredAt = fresh.deliveryDate || new Date().toISOString();
  }

  const updatedPkg = updatePackageState(pkg.id, patch);

  // Si aucune nouvelle étape fraîche mais déjà en DB, conserver la vue complète
  const displayData =
    fresh.events.length > 0 ? fresh : { ...buildTrackingDataFromDb(updatedPkg), ...fresh, events: buildTrackingDataFromDb(updatedPkg).events };

  const cardBuffer = await buildCardSafe(displayData, updatedPkg.name, {
    pickupCode: updatedPkg.pickup_code,
  });

  return {
    pkg: updatedPkg,
    trackingData: displayData,
    cardBuffer,
    newEventsCount: newEvents.length,
  };
}

/**
 * Enregistre volontairement un colis pas encore scanné en mode "en attente" (surveillance automatique).
 */
export async function registerPendingPackage(
  userId,
  rawTrackingId,
  guessedCarrier = "unknown",
  name = null,
  postalCode = null,
  { pickupCode = null, source = "manual" } = {}
) {
  const trackingId = normalizeTrackingId(rawTrackingId);
  const existing = findActivePackage(userId, trackingId);
  if (existing) {
    const cached = buildTrackingDataFromDb(existing);
    const cardBuffer = await buildCardSafe(cached, existing.name, {
      pickupCode: existing.pickup_code,
    });
    return { outcome: "already_tracked", pkg: existing, trackingData: cached, cardBuffer };
  }

  const meta = getCarrierMeta(guessedCarrier);
  const trackingUrl = buildCarrierTrackingUrl(guessedCarrier, trackingId);
  const effectiveCp = postalCode || (meta.id === "colisprive" ? getUserDefaultPostalCode(userId) : null);

  const trackingData = {
    found: true,
    pending: true,
    carrier: meta.id,
    carrierLabel: meta.name,
    provider: meta.id === "colisprive" ? "colisprive" : "pending_auto",
    trackingId,
    status: "En attente de la première activité du transporteur",
    category: "pending",
    isFinal: false,
    stepId: 1,
    stepTotal: 5,
    estimatedDelivery: null,
    deliveryDate: null,
    pickupPoint: null,
    trackingUrl,
    events: [],
    meta: effectiveCp ? { postalCode: effectiveCp } : {},
  };

  const pkg = createPackage({
    userId,
    trackingId,
    carrier: trackingData.carrier,
    carrierLabel: trackingData.carrierLabel,
    provider: trackingData.provider,
    name,
    postalCode: effectiveCp,
    pickupCode,
    source,
    status: "active",
    lastStatus: trackingData.status,
    lastCategory: "pending",
    lastStepId: 1,
    lastStepTotal: 5,
    trackingUrl,
  });

  const cardBuffer = await buildCardSafe(trackingData, pkg.name, { pickupCode: pkg.pickup_code });
  return { outcome: "added", pkg, trackingData, cardBuffer };
}

/**
 * Actualise un colis enregistré, calcule le diff complet et met à jour SQLite.
 */
export async function refreshPackage(pkg) {
  try {
    const effectiveCp = pkg.postal_code || getUserDefaultPostalCode(pkg.user_id);
    const carrierLocked = Boolean(pkg.carrier_locked);

    const fresh = await trackKnownPackage(pkg.tracking_id, pkg.provider, pkg.carrier, {
      postalCode: effectiveCp,
      carrierLocked,
    });

    if (!fresh.found) {
      if (pkg.provider === "pending_auto") {
        const updated = updatePackageState(pkg.id, { consecutiveErrors: 0, lastError: null });
        return {
          pkg: updated,
          trackingData: buildTrackingDataFromDb(updated),
          changes: { hasChanges: false, newEvents: [], summaryLines: [] },
        };
      }
      throw new Error("Aucune donnée renvoyée par le transporteur");
    }

    const newEvents = insertNewEvents(pkg.id, fresh.events || []);
    const changes = computePackageDiff(pkg, fresh, newEvents);

    const latestEventDate = fresh.events?.[0]?.date || pkg.last_event_at || null;
    const patch = {
      carrier: carrierLocked && fresh.pending ? pkg.carrier : fresh.carrier,
      carrierLabel: carrierLocked && fresh.pending ? pkg.carrier_label : fresh.carrierLabel,
      provider: carrierLocked && fresh.pending ? pkg.provider : fresh.provider,
      lastStatus: fresh.status,
      lastCategory: fresh.category,
      lastStepId: fresh.stepId,
      lastStepTotal: fresh.stepTotal,
      lastEstimatedDelivery: fresh.estimatedDelivery || pkg.last_estimated_delivery,
      lastPickupPoint: fresh.pickupPoint || pkg.last_pickup_point,
      lastEventAt: latestEventDate,
      trackingUrl: fresh.trackingUrl || pkg.tracking_url,
      extraMeta: fresh.meta || null,
      consecutiveErrors: 0,
      lastError: null,
    };

    if (newEvents.length > 0 && pkg.stale_alerted_at) {
      patch.staleAlertedAt = null;
    }

    if (fresh.category === "pickup_ready" && !pkg.pickup_ready_at) {
      patch.pickupReadyAt = new Date().toISOString();
    } else if (fresh.category !== "pickup_ready" && pkg.pickup_ready_at && !fresh.isFinal) {
      patch.pickupReadyAt = null;
      patch.pickupRemindersSent = null;
    }

    if (fresh.meta?.senderName && !pkg.auto_sender) {
      patch.autoSender = fresh.meta.senderName;
      if (!pkg.name) {
        patch.name = fresh.meta.senderName;
      }
    }

    if (fresh.isFinal) {
      patch.status = "delivered";
      patch.deliveredAt = fresh.deliveryDate || new Date().toISOString();
    }

    const updatedPkg = updatePackageState(pkg.id, patch);

    return {
      pkg: updatedPkg,
      trackingData: fresh,
      changes,
    };
  } catch (err) {
    recordPackageError(pkg.id, err.message);
    throw err;
  }
}

export function stopTrackingPackage(packageId) {
  const pkg = getPackageById(packageId);
  if (!pkg) return null;
  return archivePackage(packageId, "archived");
}

export function collectTrackingPackage(packageId) {
  const pkg = getPackageById(packageId);
  if (!pkg) return null;
  return markPackageCollected(packageId);
}
