import { getCarrierMeta } from "../config.js";
import { CATEGORY_META } from "../trackers/types.js";
import { formatDateLongFr, formatShortDateTimeFr, truncate } from "../utils/format.js";

function formatEtaDisplay(eta) {
  if (!eta) return null;
  const d = new Date(eta);
  if (!Number.isNaN(d.getTime()) && /\d{4}-\d{2}-\d{2}/.test(String(eta))) {
    return formatDateLongFr(d);
  }
  return String(eta);
}

/**
 * Compare l'état stocké en base avec les nouvelles données du transporteur
 * pour détecter absolument TOUTE modification significative.
 */
export function computePackageDiff(prevPkg, nextData, newEvents = []) {
  const changes = {
    hasChanges: false,
    newEvents,
    statusChanged: null,
    stepAdvanced: null,
    carrierDetected: null,
    estimatedDeliveryChanged: null,
    pickupPointChanged: null,
    justDelivered: false,
    enteredException: false,
    summaryLines: [],
    pushHeadline: "",
  };

  // 1. Nouvelles étapes chronologiques
  if (newEvents.length > 0) {
    changes.hasChanges = true;
    const latestNew = newEvents[newEvents.length - 1];
    const datePart = latestNew.date ? ` (${formatShortDateTimeFr(latestNew.date)})` : "";
    const locPart = latestNew.location ? ` — *${latestNew.location}*` : "";
    if (newEvents.length === 1) {
      changes.summaryLines.push(`🆕 **Nouvelle étape**${datePart} : ${latestNew.label}${locPart}`);
    } else {
      changes.summaryLines.push(`🆕 **${newEvents.length} nouvelles étapes** (dernière${datePart} : ${latestNew.label}${locPart})`);
    }
  }

  // 2. Transporteur identifié (ex: colis en attente qui vient d'être scanné pour la première fois)
  if (
    prevPkg.carrier !== nextData.carrier &&
    (prevPkg.carrier === "unknown" || prevPkg.provider === "pending_auto")
  ) {
    changes.carrierDetected = {
      from: prevPkg.carrier_label || prevPkg.carrier,
      to: nextData.carrierLabel || nextData.carrier,
    };
    changes.hasChanges = true;
    changes.summaryLines.push(`🔎 **Transporteur confirmé** : ${changes.carrierDetected.to}`);
  }

  // 3. Changement de statut principal
  const prevStatus = (prevPkg.last_status || "").trim();
  const nextStatus = (nextData.status || "").trim();
  if (nextStatus && prevStatus && prevStatus.toLowerCase() !== nextStatus.toLowerCase()) {
    changes.statusChanged = { from: prevStatus, to: nextStatus };
    changes.hasChanges = true;
    if (newEvents.length === 0) {
      changes.summaryLines.push(`🔄 **Statut modifié** : ~~${truncate(prevStatus, 70)}~~ → **${truncate(nextStatus, 90)}**`);
    }
  } else if (nextStatus && !prevStatus) {
    changes.statusChanged = { from: null, to: nextStatus };
    changes.hasChanges = true;
  }

  // 4. Avancement de la barre de progression
  const prevStep = Number(prevPkg.last_step_id || 0);
  const nextStep = Number(nextData.stepId || 0);
  if (nextStep > prevStep && prevStep > 0) {
    changes.stepAdvanced = { from: prevStep, to: nextStep, total: nextData.stepTotal || 5 };
    changes.hasChanges = true;
    changes.summaryLines.push(`📈 **Progression** : étape ${prevStep}/${changes.stepAdvanced.total} → **${nextStep}/${changes.stepAdvanced.total}**`);
  }

  // 5. Livraison estimée ajoutée ou modifiée
  const prevEta = prevPkg.last_estimated_delivery || null;
  const nextEta = nextData.estimatedDelivery || null;
  if (nextEta && nextEta !== prevEta && !nextData.isFinal) {
    changes.estimatedDeliveryChanged = {
      from: formatEtaDisplay(prevEta),
      to: formatEtaDisplay(nextEta),
    };
    changes.hasChanges = true;
    if (prevEta) {
      changes.summaryLines.push(
        `📅 **Livraison estimée modifiée** : ~~${changes.estimatedDeliveryChanged.from}~~ → **${changes.estimatedDeliveryChanged.to}**`
      );
    } else {
      changes.summaryLines.push(`📅 **Livraison estimée annoncée** : **${changes.estimatedDeliveryChanged.to}**`);
    }
  }

  // 6. Point relais / lieu de retrait attribué ou changé
  const prevPickup = (prevPkg.last_pickup_point || "").trim() || null;
  const nextPickup = (nextData.pickupPoint || "").trim() || null;
  if (nextPickup && nextPickup !== prevPickup) {
    changes.pickupPointChanged = { from: prevPickup, to: nextPickup };
    changes.hasChanges = true;
    changes.summaryLines.push(`📍 **Point de retrait** : ${nextPickup}`);
  }

  // 7. Livraison finale
  if (nextData.isFinal && prevPkg.status !== "delivered") {
    changes.justDelivered = true;
    changes.hasChanges = true;
    changes.summaryLines.unshift("🎉 **Votre colis a été livré !** Le suivi passe automatiquement en archive.");
  }

  // 8. Entrée en incident / alerte
  if (nextData.category === "exception" && (prevPkg.last_category !== "exception" || newEvents.length > 0)) {
    changes.enteredException = true;
    changes.hasChanges = true;
    changes.summaryLines.unshift("⚠️ **Alerte / Incident détecté sur votre colis !**");
  }

  // Construire l'en-tête optimisé pour la notification push mobile Discord
  const carrierMeta = getCarrierMeta(nextData.carrier, nextData.carrierLabel);
  const catMeta = CATEGORY_META[nextData.category] || CATEGORY_META.in_transit;
  const titleTag = prevPkg.name
    ? `[${carrierMeta.name}] ${prevPkg.name}`
    : `[${carrierMeta.name}] ${prevPkg.tracking_id}`;

  const latestEvent = newEvents[newEvents.length - 1] || nextData.events?.[0] || null;
  const locSuffix = latestEvent?.location ? ` *(${truncate(latestEvent.location, 50)})*` : "";

  if (changes.justDelivered) {
    changes.pushHeadline = `🎉 **${titleTag}** — Colis livré !${locSuffix}`;
  } else if (changes.enteredException) {
    changes.pushHeadline = `⚠️ **${titleTag}** — ${truncate(nextData.status, 110)}${locSuffix}`;
  } else if (nextData.category === "pickup_ready") {
    changes.pushHeadline = `🏪 **${titleTag}** — Disponible au point relais !${locSuffix}`;
  } else if (newEvents.length > 0) {
    const latest = newEvents[newEvents.length - 1];
    changes.pushHeadline = `${catMeta.emoji} **${titleTag}** — ${truncate(latest.label, 110)}${locSuffix}`;
  } else if (changes.estimatedDeliveryChanged) {
    changes.pushHeadline = `📅 **${titleTag}** — Livraison estimée : ${changes.estimatedDeliveryChanged.to}`;
  } else if (changes.pickupPointChanged) {
    changes.pushHeadline = `📍 **${titleTag}** — Point relais : ${truncate(changes.pickupPointChanged.to, 90)}`;
  } else {
    changes.pushHeadline = `${catMeta.emoji} **${titleTag}** — ${truncate(nextData.status, 110)}${locSuffix}`;
  }

  return changes;
}
