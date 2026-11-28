import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  buildGoogleMapsDirectionsUrl,
  isInQuietHours,
  parseQuietHours,
  ROOT_DIR,
} from "../src/config.js";
import {
  classifyTrackingNumber,
  extractTrackingRequestsFromText,
} from "../src/trackers/detector.js";
import { parseChronopostEventsFromXml } from "../src/trackers/providers/chronopostWs.js";
import { parseColisPriveDetailHtml } from "../src/trackers/providers/colisPrive.js";
import { detectAndTrack } from "../src/trackers/index.js";
import { computePackageDiff } from "../src/services/diffEngine.js";
import { generateTrackingCard } from "../src/services/cardGenerator.js";
import {
  buildCarrierPickerMessage,
  buildHelpEmbed,
  buildMorningBriefMessage,
  buildNotFoundMessage,
  buildPackageListMessage,
  buildPackageMessage,
  buildPickupCodeModal,
  buildPickupReminderMessage,
  buildPostalCodeModal,
  buildStalePackageMessage,
} from "../src/services/messageBuilder.js";
import { resolveCarrierAlias } from "../src/services/packageService.js";
import {
  getPackageCheckIntervalMinutes,
  isPackageDueForCheck,
} from "../src/services/scheduler.js";
import {
  buildRouteForTracking,
  extractFrenchPostalCodesFromEvents,
} from "../src/services/geoService.js";
import {
  extractTextFromRawEmail,
  extractTrackingFromEmail,
} from "../src/services/emailWatcher.js";
import {
  buildWebhookEventPayload,
  dispatchExternalAlerts,
  sendHomeAssistantEvent,
  sendWebhookAlert,
  signWebhookPayload,
  syncHomeAssistantSensor,
  testExternalChannels,
} from "../src/services/notifications.js";
import { buildPackagesCsv, buildStatsEmbed, computeUserStats } from "../src/services/statsService.js";
import {
  buildHealthEmbed,
  buildHomelabSummaryPayload,
  getHealthSnapshot,
  renderStatusBadgeSvg,
} from "../src/services/healthServer.js";
import { getDb } from "../src/database.js";

console.log("=== 1. Test extraction DM (texte libre, noms, code postal, URLs, anti-faux-positifs) ===");
assert.deepEqual(extractTrackingRequestsFromText("XY123456789FR"), [
  { trackingId: "XY123456789FR", postalCode: null, name: null },
]);
assert.deepEqual(extractTrackingRequestsFromText("XY123456789FR Clavier mécanique"), [
  { trackingId: "XY123456789FR", postalCode: null, name: "Clavier mécanique" },
]);
assert.deepEqual(extractTrackingRequestsFromText("Q12345678901 75001 Chaussures"), [
  { trackingId: "Q12345678901", postalCode: "75001", name: "Chaussures" },
]);
assert.deepEqual(
  extractTrackingRequestsFromText("https://www.laposte.fr/outils/suivre-vos-envois?code=6A12345678901 - Écran"),
  [{ trackingId: "6A12345678901", postalCode: null, name: "Écran" }]
);
assert.deepEqual(extractTrackingRequestsFromText("XY123456789FR Colis 1\n1Z999AA10123456784 Colis 2"), [
  { trackingId: "XY123456789FR", postalCode: null, name: "Colis 1" },
  { trackingId: "1Z999AA10123456784", postalCode: null, name: "Colis 2" },
]);
assert.deepEqual(extractTrackingRequestsFromText("bonjour comment ça va ?"), []);
assert.deepEqual(extractTrackingRequestsFromText("0612345678"), []);
assert.deepEqual(extractTrackingRequestsFromText("111111111111111111"), []);
assert.deepEqual(extractTrackingRequestsFromText("liste"), []);
assert.deepEqual(extractTrackingRequestsFromText("cp 75001"), []);
assert.deepEqual(extractTrackingRequestsFromText("transporteur #1 chronopost"), []);
console.log("  ✓ Extraction DM + code postal + anti-faux-positifs OK");

console.log("=== 2. Test classification des formats transporteurs & alias ===");
assert.equal(classifyTrackingNumber("XY123456789FR").bestGuess.carrier, "chronopost");
assert.equal(classifyTrackingNumber("MF123456789FR").bestGuess.carrier, "chronopost");
assert.equal(classifyTrackingNumber("6A12345678901").bestGuess.carrier, "colissimo");
assert.equal(classifyTrackingNumber("6N12345678901").bestGuess.carrier, "colissimo");
assert.equal(classifyTrackingNumber("1L00000000000").bestGuess.carrier, "laposte");
assert.equal(classifyTrackingNumber("Q12345678901").bestGuess.carrier, "colisprive");
assert.equal(classifyTrackingNumber("1Z999AA10123456784").bestGuess.carrier, "ups");
assert.equal(classifyTrackingNumber("LP00600000000000").bestGuess.carrier, "cainiao");
assert.equal(classifyTrackingNumber("3SAAAA123456789").bestGuess.carrier, "postnl");
assert.equal(classifyTrackingNumber("323200000000000000000000").bestGuess.carrier, "bpost");
assert.equal(classifyTrackingNumber("12345678").bestGuess.carrier, "mondialrelay");
assert.equal(classifyTrackingNumber("01234567890123").bestGuess.carrier, "dpd");
assert.equal(resolveCarrierAlias("chronoposte"), "chronopost");
assert.equal(resolveCarrierAlias("colis privée"), "colisprive");
assert.equal(resolveCarrierAlias("La Poste"), "laposte");
assert.equal(resolveCarrierAlias("Mondial Relay"), "mondialrelay");
console.log("  ✓ Classification + alias transporteurs OK");

console.log("=== 3. Test parseur SOAP/XML Chronopost ===");
const sampleChronoXml = `
<soap:Envelope><soap:Body><ns2:trackSkybillV2Response><return><errorCode>0</errorCode><listEventInfoComp>
  <events>
    <code>DC</code>
    <eventDate>2026-06-10T10:00:00+02:00</eventDate>
    <eventLabel>Colis en cours de préparation chez l&apos;expéditeur</eventLabel>
    <officeLabel>ENTREPOT EXPEDITEUR</officeLabel>
    <zipCode>69000</zipCode>
  </events>
  <events>
    <code>CL</code>
    <eventDate>2026-06-10T16:30:00+02:00</eventDate>
    <eventLabel>Instruction de livraison reçue</eventLabel>
    <infoCompList><name>Origine</name><value>Destinataire</value></infoCompList>
    <infoCompList><name>Date de relivraison</name><value>11/06/2026</value></infoCompList>
    <infoCompList><name>Instruction choisie</name><value>Reprogrammation de la date de livraison</value></infoCompList>
  </events>
  <events>
    <code>TA</code>
    <eventDate>2026-06-11T08:15:00+02:00</eventDate>
    <eventLabel>Colis en cours de livraison par le livreur</eventLabel>
    <officeLabel>PARIS CHRONOPOST</officeLabel>
    <zipCode>75001</zipCode>
    <infoCompList><name>Type de livraison</name><value>Livraison avec Chrono Pass sécurisé</value></infoCompList>
    <infoCompList><name>Type de froid</name><value>Température ambiante</value></infoCompList>
  </events>
  <events>
    <code>D</code>
    <eventDate>2026-06-11T14:30:00+02:00</eventDate>
    <eventLabel>Livraison effectuée</eventLabel>
    <officeLabel>PARIS - RELAIS EXEMPLE</officeLabel>
    <zipCode>75001</zipCode>
    <infoCompList><name>Point de livraison</name><value>RELAIS EXEMPLE - 10 RUE DE RIVOLI - 75001 - PARIS - FR</value></infoCompList>
    <infoCompList><name>Commentaire</name><value>Colis remis contre code PIN</value></infoCompList>
  </events>
</listEventInfoComp></return></ns2:trackSkybillV2Response></soap:Body></soap:Envelope>`;
const parsedChrono = parseChronopostEventsFromXml(sampleChronoXml);
assert.equal(parsedChrono.events.length, 4);
assert.equal(parsedChrono.events[0].label, "Livraison effectuée");
assert.equal(parsedChrono.events[0].details[0], "Colis remis contre code PIN");
assert.equal(parsedChrono.meta.deliveryType, "Livraison avec Chrono Pass sécurisé");
assert.equal(parsedChrono.meta.deliveryInstruction, "Reprogrammation de la date de livraison");
assert.equal(parsedChrono.meta.rescheduledDate, "11/06/2026");
assert.equal(parsedChrono.meta.coldChain, null);
const clEvent = parsedChrono.events.find((e) => e.code === "CL");
assert.ok(clEvent.details[0].includes("Reprogrammation de la date de livraison"));
assert.ok(parsedChrono.pickupPoint.includes("75001"));
console.log("  ✓ Parseur XML Chronopost (v2.0.1 enrichi) OK");

console.log("=== 4. Test parseur HTML Colis Privé ===");
const sampleCpHtml = `
<div class="BandeauInfoColis"><div class="divStatut">Votre colis est en cours de livraison</div></div>
<table class="historiqueColis">
  <tr><th>Date</th><th>Statut</th></tr>
  <tr><td>26/11/2026 08:15</td><td>Votre colis est pris en charge par votre livreur Colis Privé</td></tr>
  <tr><td>25/11/2026 22:40</td><td>Votre colis est arrivé sur notre agence régionale</td></tr>
  <tr><td>24/11/2026 14:10</td><td>Votre colis a été expédié par votre vendeur</td></tr>
</table>`;
const cpParsed = parseColisPriveDetailHtml("Q12345678901", sampleCpHtml);
assert.equal(cpParsed.found, true);
assert.equal(cpParsed.carrier, "colisprive");
assert.equal(cpParsed.events.length, 3);
assert.equal(cpParsed.category, "out_for_delivery");
console.log("  ✓ Parseur Colis Privé OK");

console.log("=== 5. Test moteur de diff + génération PNG dark-mode + échappement XML ===");
const mockTrackingData = {
  found: true,
  pending: false,
  carrier: "chronopost",
  carrierLabel: "Chronopost",
  provider: "chronopost_ws",
  trackingId: "XY123456789FR",
  status: "Livraison effectuée",
  category: "delivered",
  isFinal: true,
  stepId: 5,
  stepTotal: 5,
  estimatedDelivery: null,
  deliveryDate: "2026-06-11T14:30:00+02:00",
  pickupPoint: parsedChrono.pickupPoint,
  trackingUrl: "https://www.chronopost.fr/tracking-no-cms/suivi-page?langue=fr&listeNumerosLT=XY123456789FR",
  events: parsedChrono.events,
  meta: parsedChrono.meta,
};

const fakePrevPkg = {
  id: 1,
  tracking_id: "XY123456789FR",
  carrier: "chronopost",
  carrier_label: "Chronopost",
  provider: "chronopost_ws",
  name: "Écran & Clavier <Test>",
  postal_code: null,
  status: "active",
  last_status: "Colis en cours de livraison par le livreur",
  last_category: "out_for_delivery",
  last_step_id: 4,
  last_estimated_delivery: "2026-06-12T00:00:00Z",
  last_pickup_point: null,
};

const diff = computePackageDiff(fakePrevPkg, mockTrackingData, [parsedChrono.events[0]]);
assert.equal(diff.hasChanges, true);
assert.equal(diff.justDelivered, true);
assert.ok(diff.pickupPointChanged !== null);
assert.ok(diff.stepAdvanced !== null);

const pngBuf = await generateTrackingCard(mockTrackingData, "Écran & Clavier <Test> 'OK'");
assert.ok(Buffer.isBuffer(pngBuf) && pngBuf.length > 5000);
assert.equal(pngBuf[0], 0x89);
assert.equal(pngBuf[1], 0x50);
assert.equal(pngBuf[2], 0x4e);
assert.equal(pngBuf[3], 0x47);

const msg = buildPackageMessage(fakePrevPkg, mockTrackingData, { mode: "update", changes: diff, cardBuffer: pngBuf });
assert.equal(msg.embeds.length, 1);
assert.equal(msg.files.length, 1);
assert.equal(msg.components.length, 2);
assert.equal(buildCarrierPickerMessage(fakePrevPkg).components.length, 1);
assert.ok(buildPostalCodeModal(fakePrevPkg, "colisprive").data.custom_id.startsWith("pkg_postal_modal:1"));
assert.ok(buildHelpEmbed().data.title);
assert.ok(buildPackageListMessage([fakePrevPkg]).embeds.length === 1);
assert.ok(
  buildNotFoundMessage({
    trackingId: "Q12345678901",
    guessedCarrier: "colisprive",
    guessedCarrierLabel: "Colis Privé",
    guessedNeedsPostalCode: true,
    trackingUrl: "https://colisprive.fr/",
  }).embeds.length === 1
);
console.log(`  ✓ Diff, PNG (${pngBuf.length} octets), boutons, modals et embeds OK`);

console.log("=== 5b. Test mode livraison jour J Chronopost (bouton carte live, diff, PNG, scheduler adaptatif) ===");
const outForDeliveryData = {
  ...mockTrackingData,
  status: "Colis en cours de livraison par le livreur",
  category: "out_for_delivery",
  isFinal: false,
  stepId: 4,
  deliveryDate: null,
  pickupPoint: null,
  events: parsedChrono.events.slice(1),
};
const prevInTransitPkg = {
  ...fakePrevPkg,
  last_status: "Colis en cours d'acheminement",
  last_category: "in_transit",
  last_step_id: 3,
};
const diffOut = computePackageDiff(prevInTransitPkg, outForDeliveryData, [parsedChrono.events[1]]);
assert.equal(diffOut.enteredOutForDelivery, true);
assert.ok(diffOut.pushHeadline.includes("En cours de livraison"));
assert.ok(diffOut.summaryLines.some((l) => l.includes("Localiser le camion")));

const outPngBuf = await generateTrackingCard(outForDeliveryData, "Colis Jour J");
assert.ok(Buffer.isBuffer(outPngBuf) && outPngBuf.length > 5000);

const outMsg = buildPackageMessage(prevInTransitPkg, outForDeliveryData, {
  mode: "update",
  changes: diffOut,
  cardBuffer: outPngBuf,
});
const row2Labels = outMsg.components[1].components.map((b) => b.data.label);
assert.ok(row2Labels.includes("Localiser le camion"));
assert.ok(outMsg.embeds[0].data.fields.some((f) => f.name.includes("Livraison en cours aujourd'hui")));

// Une fois livré, le bouton revient à "Suivi en ligne"
const deliveredRow2Labels = msg.components[1].components.map((b) => b.data.label);
assert.ok(deliveredRow2Labels.includes("Suivi en ligne"));

// Scheduler adaptatif : 4 min le jour J vs 10 min en transit
const testCfg = { checkIntervalMinutes: 10, deliveryCheckIntervalMinutes: 4 };
const nowMs = Date.UTC(2026, 5, 11, 10, 10, 0);
const fiveMinAgoSql = "2026-06-11 10:05:00";
assert.equal(getPackageCheckIntervalMinutes({ last_category: "out_for_delivery" }, testCfg), 4);
assert.equal(getPackageCheckIntervalMinutes({ last_category: "in_transit" }, testCfg), 10);
assert.equal(
  isPackageDueForCheck({ last_category: "out_for_delivery", last_check: fiveMinAgoSql }, nowMs, testCfg),
  true
);
assert.equal(
  isPackageDueForCheck({ last_category: "in_transit", last_check: fiveMinAgoSql }, nowMs, testCfg),
  false
);
console.log(`  ✓ Jour J Chronopost (PNG ${outPngBuf.length} octets, bouton carte live, scheduler adaptatif) OK`);

console.log("=== 6. Test SQLite v2 (migration + index partiel + user_settings + live message) ===");
const tmpDbPath = join(ROOT_DIR, "data", "test-tmp.db");
const tmpDb = getDb(tmpDbPath);
tmpDb
  .prepare(
    "INSERT INTO packages (user_id, tracking_id, carrier, provider, postal_code, carrier_locked, status) VALUES ('111111111111111111', 'TESTCP123456', 'colisprive', 'colisprive', '75001', 1, 'active')"
  )
  .run();
tmpDb
  .prepare("UPDATE packages SET status = 'archived' WHERE tracking_id = 'TESTCP123456'")
  .run();
// Le ré-ajout après archivage doit réussir grâce à l'index partiel WHERE status = 'active'
tmpDb
  .prepare(
    "INSERT INTO packages (user_id, tracking_id, carrier, provider, postal_code, carrier_locked, status) VALUES ('111111111111111111', 'TESTCP123456', 'colisprive', 'colisprive', '75001', 1, 'active')"
  )
  .run();
tmpDb
  .prepare("INSERT INTO user_settings (user_id, default_postal_code) VALUES ('111111111111111111', '75001')")
  .run();
tmpDb
  .prepare("UPDATE packages SET live_channel_id = '999', live_message_id = '888' WHERE tracking_id = 'TESTCP123456' AND status = 'active'")
  .run();
const row = tmpDb
  .prepare("SELECT postal_code, carrier_locked, live_channel_id, live_message_id FROM packages WHERE tracking_id = 'TESTCP123456' AND status = 'active'")
  .get();
assert.equal(row.postal_code, "75001");
assert.equal(row.carrier_locked, 1);
assert.equal(row.live_channel_id, "999");
assert.equal(row.live_message_id, "888");
tmpDb.close();
for (const ext of ["", "-shm", "-wal"]) {
  const f = tmpDbPath + ext;
  if (existsSync(f)) rmSync(f, { force: true });
}
console.log("  ✓ SQLite v2 + user_settings OK");

console.log("=== 7. Test v2.1 : Heures silencieuses, géocodage France, carte PNG trajet & code retrait ===");
const qh = parseQuietHours("23:00-07:00");
assert.ok(qh !== null);
assert.equal(isInQuietHours(qh, new Date("2026-06-11T01:30:00+02:00"), "Europe/Paris"), true);
assert.equal(isInQuietHours(qh, new Date("2026-06-11T14:00:00+02:00"), "Europe/Paris"), false);
assert.equal(
  getPackageCheckIntervalMinutes(
    { last_category: "in_transit" },
    { checkIntervalMinutes: 10, deliveryCheckIntervalMinutes: 4, nightCheckIntervalMinutes: 30, quietHours: qh, timezone: "Europe/Paris" },
    new Date("2026-06-11T02:00:00+02:00")
  ),
  30
);

const routeEvents = [
  { date: "2026-06-11T08:00:00+02:00", location: "DIJON CHRONOPOST (21000)", label: "En cours de livraison" },
  { date: "2026-06-10T18:00:00+02:00", location: "CORBAS CHRONOPOST (69150)", label: "Tri effectué" },
];
const extractedCps = extractFrenchPostalCodesFromEvents(routeEvents);
assert.deepEqual(
  extractedCps.map((s) => s.postalCode),
  ["69150", "21000"]
);
const route = await buildRouteForTracking({ events: routeEvents }, { allowNetwork: false });
assert.ok(route && route.points.length === 2);
assert.ok(route.totalKm > 140 && route.totalKm < 220);

const routePng = await generateTrackingCard(outForDeliveryData, "Colis Route France", {
  route,
  pickupCode: "4829",
});
assert.ok(Buffer.isBuffer(routePng) && routePng.length > 5000);
assert.ok(buildGoogleMapsDirectionsUrl("10 Rue de Rivoli 75001 Paris").includes("google.com/maps"));

const pickupReadyPkg = {
  ...fakePrevPkg,
  pickup_code: "4829",
  last_category: "pickup_ready",
  last_pickup_point: "RELAIS EXEMPLE - 10 RUE DE RIVOLI - 75001 PARIS",
};
const pickupReadyData = {
  ...mockTrackingData,
  category: "pickup_ready",
  isFinal: false,
  meta: { ...mockTrackingData.meta, companionParcel: "XY987654321FR" },
};
const pickupMsg = buildPackageMessage(pickupReadyPkg, pickupReadyData, { mode: "view" });
assert.equal(pickupMsg.components.length, 3);
assert.ok(pickupMsg.components[1].components.some((b) => b.data.label === "Itinéraire"));
assert.ok(pickupMsg.components[1].components.some((b) => b.data.label?.includes("4829")));
assert.ok(pickupMsg.components[2].components.some((b) => b.data.label === "Colis récupéré"));
assert.ok(pickupMsg.components[2].components.some((b) => b.data.custom_id === "pkg_add_companion:XY987654321FR"));
assert.ok(buildPickupCodeModal(pickupReadyPkg).data.custom_id === "pkg_code_modal:1");
assert.ok(buildMorningBriefMessage([pickupReadyPkg]).embeds.length === 1);
assert.ok(buildPickupReminderMessage(pickupReadyPkg, 3).components[0].components.length >= 2);
assert.ok(buildStalePackageMessage(fakePrevPkg, 5).embeds.length === 1);
console.log(`  ✓ Heures silencieuses, trajet France (${route.totalKm} km), PNG (${routePng.length} o), boutons v2.1 OK`);

console.log("=== 8. Test v2.1 : Parseur e-mail IMAP (Gmail/Outlook/etc.), notifications externes, stats & santé ===");
const rawMime = [
  "Content-Type: multipart/alternative; boundary=\"BOUND123\"",
  "",
  "--BOUND123",
  "Content-Type: text/plain; charset=utf-8",
  "Content-Transfer-Encoding: quoted-printable",
  "",
  "Bonjour, votre colis exp=C3=A9di=C3=A9 par Boutique Exemple est en route !",
  "Num=C3=A9ro de suivi Chronopost : XY123456789FR",
  "Votre code Chrono Pass : 7391",
  "--BOUND123",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Suivez votre colis <a href=\"https://www.chronopost.fr/tracking-no-cms/suivi-page?langue=fr&amp;listeNumerosLT=XY123456789FR\">ici</a></p>",
  "--BOUND123--",
].join("\r\n");
const decodedMime = extractTextFromRawEmail(rawMime);
assert.ok(decodedMime.text.includes("expédié"));
const parsedMail = extractTrackingFromEmail({
  subject: "Votre commande Boutique Exemple a été expédiée",
  fromName: "Boutique Exemple",
  fromAddress: "commandes@boutique-exemple.fr",
  text: decodedMime.text,
  html: decodedMime.html,
});
assert.equal(parsedMail.isShippingEmail, true);
assert.equal(parsedMail.trackingIds.length, 1);
assert.equal(parsedMail.trackingIds[0].trackingId, "XY123456789FR");
assert.equal(parsedMail.pickupCode, "7391");
assert.equal(parsedMail.suggestedName, "Boutique Exemple");

const nonShippingMail = extractTrackingFromEmail({
  subject: "Votre relevé mensuel",
  fromName: "Banque",
  fromAddress: "info@banque.fr",
  text: "Votre facture n°1234567890 est disponible.",
});
assert.equal(nonShippingMail.isShippingEmail, false);
assert.equal(nonShippingMail.trackingIds.length, 0);

// Test notifications externes (SMS Free + ntfy mockés)
const sentCalls = [];
const mockFetch = async (url, opts) => {
  sentCalls.push({ url, opts });
  return { ok: true, status: 200 };
};
const alertRes = await dispatchExternalAlerts(
  {
    pkg: pickupReadyPkg,
    trackingData: outForDeliveryData,
    changes: diffOut,
    eventKind: "update",
  },
  {
    cfg: {
      timezone: "Europe/Paris",
      quietHours: null,
      notifications: {
        criticalOnly: true,
        freeMobileRecipients: [{ name: "moi", user: "1234", pass: "secret" }],
        ntfyServer: "https://ntfy.sh",
        ntfyTopic: "test-topic",
        ntfyToken: "",
      },
    },
    fetchFn: mockFetch,
  }
);
assert.equal(alertRes.skipped, false);
assert.equal(alertRes.sms.ok, true);
assert.equal(alertRes.ntfy.ok, true);
assert.equal(sentCalls.length, 2);
assert.ok(sentCalls[0].url.includes("smsapi.free-mobile.fr"));
assert.ok(sentCalls[1].opts.body.includes("4829"));

// Test statistiques + santé
const mockStatsRows = [
  {
    id: 1,
    tracking_id: "XY123456789FR",
    carrier: "chronopost",
    carrier_label: "Chronopost",
    name: "Clavier",
    status: "delivered",
    last_category: "delivered",
    source: "email",
    first_event_date: "2026-06-10T10:00:00Z",
    delivered_at: "2026-06-11T10:00:00Z",
    created_at: "2026-06-10T10:00:00",
  },
  {
    id: 2,
    tracking_id: "6A12345678901",
    carrier: "colissimo",
    carrier_label: "Colissimo",
    name: "Écran",
    status: "delivered",
    last_category: "delivered",
    source: "manual",
    first_event_date: "2026-06-01T10:00:00Z",
    delivered_at: "2026-06-04T10:00:00Z",
    created_at: "2026-06-01T10:00:00",
  },
];
const computedStats = computeUserStats("111", mockStatsRows);
assert.equal(computedStats.total, 2);
assert.equal(computedStats.delivered, 2);
assert.equal(computedStats.emailImported, 1);
assert.equal(Math.round(computedStats.avgDeliveryHours), 48);
assert.ok(buildStatsEmbed(computedStats).data.title.includes("Statistiques"));
assert.equal(getHealthSnapshot(null).version, "2.1.0");
assert.ok(buildHealthEmbed(null).data.title.includes("2.1.0"));
console.log("  ✓ E-mails IMAP, SMS Free + ntfy, statistiques et santé OK");

console.log("=== 9. Test v2.1 : Webhooks HMAC, Home Assistant, API Homelab, Badges SVG & Export CSV ===");
const whCalls = [];
const mockWhFetch = async (url, opts) => {
  whCalls.push({ url, opts });
  return { ok: true, status: 200 };
};
const whPayload = buildWebhookEventPayload({
  pkg: pickupReadyPkg,
  trackingData: outForDeliveryData,
  changes: diffOut,
  eventKind: "update",
  title: "🚚 Livraison aujourd'hui",
  lines: ["En cours de livraison", "Code retrait : 4829"],
});
assert.equal(whPayload.event, "out_for_delivery");
assert.equal(whPayload.package.pickupCode, "4829");
assert.ok(whPayload.package.liveMapUrl.includes("chronopost.fr"));

const whRes = await sendWebhookAlert(whPayload, {
  cfg: {
    notifications: {
      webhookUrls: [
        "https://homelab.local/webhook/colis",
        "https://discord.com/api/webhooks/123456/abcdef",
      ],
      webhookSecret: "mon-secret-hmac",
    },
  },
  fetchFn: mockWhFetch,
});
assert.equal(whRes.ok, true);
assert.equal(whCalls.length, 2);
// 1er appel : générique avec signature HMAC-SHA256
const expectedSig = signWebhookPayload(whCalls[0].opts.body, "mon-secret-hmac");
assert.equal(whCalls[0].opts.headers["X-PackageTracker-Signature"], expectedSig);
assert.equal(whCalls[0].opts.headers["X-PackageTracker-Event"], "out_for_delivery");
// 2e appel : Discord Webhook auto-embed
const discordWhBody = JSON.parse(whCalls[1].opts.body);
assert.equal(discordWhBody.embeds.length, 1);
assert.ok(discordWhBody.embeds[0].fields.some((f) => f.value.includes("4829")));

// Test Home Assistant (event + notify + sensor)
const haCalls = [];
const mockHaFetch = async (url, opts) => {
  haCalls.push({ url, opts });
  return { ok: true, status: 200 };
};
const haCfg = {
  notifications: {
    homeAssistant: {
      url: "http://homeassistant.local:8123",
      token: "ha-token-123",
      notifyService: "notify.mobile_app_tel",
      entityId: "sensor.package_tracker",
    },
  },
};
const haEvtRes = await sendHomeAssistantEvent(whPayload, { cfg: haCfg, fetchFn: mockHaFetch });
const haSensorRes = await syncHomeAssistantSensor({
  cfg: haCfg,
  fetchFn: mockHaFetch,
  activePackages: [pickupReadyPkg],
});
assert.equal(haEvtRes.ok, true);
assert.equal(haSensorRes.ok, true);
assert.ok(haCalls.some((c) => c.url.endsWith("/api/events/package_tracker_update")));
assert.ok(haCalls.some((c) => c.url.endsWith("/api/services/notify/mobile_app_tel")));
assert.ok(haCalls.some((c) => c.url.endsWith("/api/states/sensor.package_tracker")));

// Test /suivi tester
const testChanRes = await testExternalChannels("all", {
  cfg: {
    timezone: "Europe/Paris",
    quietHours: null,
    notifications: {
      freeMobileRecipients: [],
      ntfyTopic: "",
      webhookUrls: ["https://homelab.local/test"],
      webhookSecret: "",
      homeAssistant: haCfg.notifications.homeAssistant,
    },
  },
  fetchFn: mockHaFetch,
});
assert.equal(testChanRes.webhook.ok, true);
assert.equal(testChanRes.homeAssistant.ok, true);
assert.equal(testChanRes.sms.skipped, true);

// Test API Homelab summary + SVG badge + CSV Excel FR
const homelabSummary = buildHomelabSummaryPayload([pickupReadyPkg]);
assert.equal(homelabSummary.active_count, 1);
assert.equal(homelabSummary.pickup_ready_count, 1);
const badgeSvg = renderStatusBadgeSvg("Colis suivis", "2 (1 jour J)", "#38BDF8");
assert.ok(badgeSvg.startsWith("<svg") && badgeSvg.includes("Colis suivis"));

const csvBuf = buildPackagesCsv("111", mockStatsRows);
const csvStr = csvBuf.toString("utf-8");
assert.ok(csvStr.startsWith("\uFEFFID;Numéro de suivi"));
assert.ok(csvStr.includes("XY123456789FR") && csvStr.includes("1,0"));
console.log("  ✓ Webhooks HMAC/Discord, Home Assistant, Homelab API, Badges SVG & Export CSV OK");

// Optionnel : test live si LIVE_TRACKING_ID est fourni par le développeur
if (process.env.LIVE_TRACKING_ID) {
  console.log(`=== 7. Test LIVE optionnel (${process.env.LIVE_TRACKING_ID}) ===`);
  const live = await detectAndTrack(process.env.LIVE_TRACKING_ID, {
    postalCode: process.env.LIVE_POSTAL_CODE || null,
  });
  console.log("  Résultat live :", {
    found: live.found,
    carrier: live.carrier || live.guessedCarrier,
    status: live.status,
    events: live.events?.length || 0,
  });
}

console.log("\n🎉 TOUS LES TESTS SONT PASSÉS AVEC SUCCÈS !");
