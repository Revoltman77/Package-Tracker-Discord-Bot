import { getGeoCache, setGeoCache } from "../database.js";
import { logger } from "../utils/logger.js";

/**
 * Cache intégré des principaux hubs logistiques / grandes villes françaises
 * pour un tracé instantané sans même solliciter geo.api.gouv.fr.
 */
const BUILTIN_FR_HUBS = {
  "75001": { city: "Paris", lat: 48.8606, lon: 2.3376 },
  "75015": { city: "Paris", lat: 48.8421, lon: 2.299 },
  "93290": { city: "Roissy / Tremblay", lat: 48.9786, lon: 2.5586 },
  "95700": { city: "Roissy CDG", lat: 49.0047, lon: 2.5177 },
  "91380": { city: "Chilly-Mazarin", lat: 48.7031, lon: 2.3133 },
  "94550": { city: "Chevilly-Larue", lat: 48.7675, lon: 2.3536 },
  "92230": { city: "Gennevilliers", lat: 48.9333, lon: 2.2964 },
  "77550": { city: "Moissy-Cramayel", lat: 48.6272, lon: 2.5928 },
  "69150": { city: "Corbas", lat: 45.6675, lon: 4.9019 },
  "69000": { city: "Lyon", lat: 45.764, lon: 4.8357 },
  "38070": { city: "St-Quentin-Fallavier", lat: 45.6326, lon: 5.1095 },
  "21000": { city: "Dijon", lat: 47.322, lon: 5.0415 },
  "13000": { city: "Marseille", lat: 43.2965, lon: 5.3698 },
  "13127": { city: "Vitrolles", lat: 43.4553, lon: 5.2489 },
  "31000": { city: "Toulouse", lat: 43.6047, lon: 1.4442 },
  "31150": { city: "Bruguières", lat: 43.7242, lon: 1.4112 },
  "33000": { city: "Bordeaux", lat: 44.8378, lon: -0.5792 },
  "33610": { city: "Cestas", lat: 44.7448, lon: -0.6817 },
  "44000": { city: "Nantes", lat: 47.2184, lon: -1.5536 },
  "44980": { city: "Sainte-Luce", lat: 47.2496, lon: -1.4864 },
  "59000": { city: "Lille", lat: 50.6292, lon: 3.0573 },
  "59810": { city: "Lesquin", lat: 50.5892, lon: 3.1112 },
  "67000": { city: "Strasbourg", lat: 48.5734, lon: 7.7521 },
  "67118": { city: "Geispolsheim", lat: 48.515, lon: 7.6461 },
  "35000": { city: "Rennes", lat: 48.1173, lon: -1.6778 },
  "06000": { city: "Nice", lat: 43.7102, lon: 7.262 },
  "34000": { city: "Montpellier", lat: 43.6108, lon: 3.8767 },
  "51100": { city: "Reims", lat: 49.2583, lon: 4.0317 },
  "54000": { city: "Nancy", lat: 48.6921, lon: 6.1844 },
  "57000": { city: "Metz", lat: 49.1193, lon: 6.1757 },
  "76000": { city: "Rouen", lat: 49.4432, lon: 1.0999 },
  "45000": { city: "Orléans", lat: 47.9029, lon: 1.9093 },
  "37000": { city: "Tours", lat: 47.3941, lon: 0.6848 },
  "63000": { city: "Clermont-Ferrand", lat: 45.7772, lon: 3.087 },
  "25000": { city: "Besançon", lat: 47.2378, lon: 6.0241 },
  "72000": { city: "Le Mans", lat: 48.0061, lon: 0.1996 },
  "14000": { city: "Caen", lat: 49.1829, lon: -0.3707 },
  "29200": { city: "Brest", lat: 48.3904, lon: -4.4861 },
};

/**
 * Extrait les codes postaux métropolitains français dans l'ordre chronologique (du plus ancien au plus récent)
 * à partir des lieux d'événements d'un colis.
 */
export function extractFrenchPostalCodesFromEvents(events = []) {
  if (!Array.isArray(events) || events.length === 0) return [];
  // Les événements sont triés du plus récent au plus ancien -> on parcourt à l'envers
  const chronological = [...events].reverse();
  const seen = new Set();
  const stops = [];

  for (const evt of chronological) {
    const loc = String(evt.location || "");
    const m = loc.match(/\b((?:0[1-9]|[1-8]\d|9[0-5])\d{3})\b/);
    if (!m) continue;
    const cp = m[1];
    // Chronopost met parfois "20000" en code postal générique sur les scans DC d'entrepôts continentaux
    if (cp === "20000" && !/ajaccio|corse/i.test(loc)) continue;
    if (seen.has(cp)) continue;
    seen.add(cp);
    stops.push({
      postalCode: cp,
      rawLocation: loc,
      date: evt.date || null,
    });
  }

  return stops.slice(-6);
}

/**
 * Résout un code postal métropolitain français en coordonnées GPS via le cache SQLite / built-in
 * puis l'API publique gratuite geo.api.gouv.fr (aucune clé requise).
 */
export async function resolveFrenchPostalCode(postalCode, { allowNetwork = true, fetchFn = fetch } = {}) {
  const cp = String(postalCode || "").trim();
  if (!/^(?:0[1-9]|[1-8]\d|9[0-5])\d{3}$/.test(cp)) return null;

  if (BUILTIN_FR_HUBS[cp]) {
    return { postalCode: cp, ...BUILTIN_FR_HUBS[cp] };
  }

  try {
    const cached = getGeoCache(cp);
    if (cached) {
      return { postalCode: cp, city: cached.city, lat: cached.lat, lon: cached.lon };
    }
  } catch {
    // Base non initialisée dans certains tests unitaires isolés
  }

  if (!allowNetwork) return null;

  try {
    const url = `https://geo.api.gouv.fr/communes?codePostal=${encodeURIComponent(cp)}&fields=nom,centre&format=json`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return null;
    const data = await res.json();
    const first = Array.isArray(data) ? data.find((c) => Array.isArray(c?.centre?.coordinates)) : null;
    if (!first) return null;

    const [lon, lat] = first.centre.coordinates;
    const city = first.nom || cp;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    try {
      setGeoCache(cp, city, lat, lon);
    } catch {
      // ignore
    }

    return { postalCode: cp, city, lat, lon };
  } catch (err) {
    logger.debug("GEO", `Échec géocodage CP ${cp}: ${err.message}`);
    return null;
  }
}

export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Construit le tracé géographique France métropolitaine (points + distance totale) pour un colis.
 */
export async function buildRouteForTracking(trackingData, { allowNetwork = true, fetchFn = fetch } = {}) {
  const rawStops = extractFrenchPostalCodesFromEvents(trackingData?.events || []);
  if (rawStops.length === 0) return null;

  const resolved = await Promise.all(
    rawStops.map((s) => resolveFrenchPostalCode(s.postalCode, { allowNetwork, fetchFn }))
  );

  // Filtrer les coordonnées dans le cadre de la France métropolitaine
  const points = [];
  for (const pt of resolved) {
    if (!pt) continue;
    if (pt.lat < 41.2 || pt.lat > 51.3 || pt.lon < -5.4 || pt.lon > 9.8) continue;
    // Éviter deux points quasi-identiques (< 8 km) consécutifs
    const prev = points[points.length - 1];
    if (prev && haversineKm(prev, pt) < 8) continue;
    points.push(pt);
  }

  if (points.length === 0) return null;

  let totalKm = 0;
  for (let i = 1; i < points.length; i++) {
    totalKm += haversineKm(points[i - 1], points[i]);
  }

  return {
    points,
    totalKm: Math.round(totalKm),
  };
}
