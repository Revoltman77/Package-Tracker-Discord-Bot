import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT_DIR } from "../src/config.js";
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
  buildNotFoundMessage,
  buildPackageListMessage,
  buildPackageMessage,
  buildPostalCodeModal,
} from "../src/services/messageBuilder.js";
import { resolveCarrierAlias } from "../src/services/packageService.js";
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
    <code>TA</code>
    <eventDate>2026-06-11T08:15:00+02:00</eventDate>
    <eventLabel>Colis en cours de livraison par le livreur</eventLabel>
    <officeLabel>PARIS CHRONOPOST</officeLabel>
    <zipCode>75001</zipCode>
    <infoCompList><name>Type de livraison</name><value>Livraison Standard</value></infoCompList>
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
assert.equal(parsedChrono.events.length, 3);
assert.equal(parsedChrono.events[0].label, "Livraison effectuée");
assert.equal(parsedChrono.events[0].details[0], "Colis remis contre code PIN");
assert.ok(parsedChrono.pickupPoint.includes("75001"));
console.log("  ✓ Parseur XML Chronopost OK");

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

console.log("=== 6. Test SQLite v2 (migration + index partiel + user_settings) ===");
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
const row = tmpDb
  .prepare("SELECT postal_code, carrier_locked FROM packages WHERE tracking_id = 'TESTCP123456' AND status = 'active'")
  .get();
assert.equal(row.postal_code, "75001");
assert.equal(row.carrier_locked, 1);
tmpDb.close();
for (const ext of ["", "-shm", "-wal"]) {
  const f = tmpDbPath + ext;
  if (existsSync(f)) rmSync(f, { force: true });
}
console.log("  ✓ SQLite v2 + user_settings OK");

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
