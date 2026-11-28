import sharp from "sharp";
import { getCarrierMeta } from "../config.js";
import { CATEGORY_META } from "../trackers/types.js";
import { escapeXml, formatDateLongFr, formatShortDateTimeFr, truncate } from "../utils/format.js";

const CARD_WIDTH = 780;
const OUTER_PAD = 18;
const INNER_X = OUTER_PAD;
const INNER_W = CARD_WIDTH - OUTER_PAD * 2;
const CONTENT_LEFT = INNER_X + 28;
const CONTENT_RIGHT = INNER_X + INNER_W - 28;

const STAGE_LABELS = ["Prépa", "Pris en charge", "Acheminement", "Livraison", "Livré"];

// Silhouette simplifiée de la France métropolitaine (coordonnées [lon, lat]) pour la mini-carte de trajet
const FRANCE_OUTLINE_COORDS = [
  [-1.9, 49.65], [1.6, 50.95], [2.55, 51.08], [4.2, 50.0], [5.85, 49.55],
  [8.2, 48.95], [7.55, 47.6], [6.1, 46.2], [7.0, 45.1], [7.65, 44.1],
  [7.4, 43.75], [5.4, 43.25], [3.15, 42.45], [1.7, 42.55], [-0.4, 42.85],
  [-1.78, 43.36], [-1.25, 45.6], [-2.1, 47.25], [-4.75, 48.4], [-3.5, 48.85],
  [-1.6, 48.65], [-1.9, 49.65],
];

function projectFrancePoint(lon, lat, boxX, boxY, boxW, boxH) {
  const minLon = -5.2;
  const maxLon = 8.6;
  const minLat = 42.1;
  const maxLat = 51.3;
  const x = boxX + ((lon - minLon) / (maxLon - minLon)) * boxW;
  const y = boxY + ((maxLat - lat) / (maxLat - minLat)) * boxH;
  return { x, y };
}

function renderFranceRouteSvg(route, x, y, width, accentHex, isFinal) {
  const height = 104;
  const mapBoxX = x + 14;
  const mapBoxY = y + 10;
  const mapBoxW = 108;
  const mapBoxH = 84;
  const lines = [];

  // Conteneur de la bande trajet
  lines.push(
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="12" fill="#1E1F22" stroke="#35373E" stroke-width="1" />`
  );

  // Silhouette de la France
  const polyPoints = FRANCE_OUTLINE_COORDS.map(([lon, lat]) => {
    const p = projectFrancePoint(lon, lat, mapBoxX, mapBoxY, mapBoxW, mapBoxH);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(" ");
  lines.push(
    `<polygon points="${polyPoints}" fill="#2B2D31" stroke="#474A54" stroke-width="1.2" stroke-linejoin="round" />`
  );

  const projected = route.points.map((pt) => ({
    ...pt,
    ...projectFrancePoint(pt.lon, pt.lat, mapBoxX, mapBoxY, mapBoxW, mapBoxH),
  }));

  const routeColor = isFinal ? "#22C55E" : accentHex;
  if (projected.length >= 2) {
    const pathD = projected
      .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    lines.push(
      `<path d="${pathD}" fill="none" stroke="${routeColor}" stroke-width="2.2" stroke-dasharray="4 3" stroke-linecap="round" />`
    );
  }

  for (let i = 0; i < projected.length; i++) {
    const p = projected[i];
    const isLatest = i === projected.length - 1;
    if (isLatest) {
      lines.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="7.5" fill="${routeColor}" fill-opacity="0.25" />`);
      lines.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${routeColor}" />`);
      lines.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="1.6" fill="#FFFFFF" />`);
    } else {
      lines.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3" fill="#949BA4" />`);
    }
  }

  // Colonne texte à droite de la mini-carte
  const infoX = mapBoxX + mapBoxW + 20;
  const maxChars = 60;
  const kmBadge = route.totalKm > 0 ? `  •  ~${route.totalKm} km parcourus` : "";
  lines.push(
    `<text x="${infoX}" y="${y + 26}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="10.5" font-weight="700" fill="${routeColor}" letter-spacing="0.8">${escapeXml(`PARCOURS EN FRANCE${kmBadge}`)}</text>`
  );

  const stopsText = projected
    .map((p) => `${p.city} (${p.postalCode.slice(0, 2)})`)
    .join("  →  ");
  const stopLines = wrapLines(stopsText, maxChars, 2);
  let ty = y + 48;
  for (const sl of stopLines) {
    lines.push(
      `<text x="${infoX}" y="${ty}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="600" fill="#F2F3F5">${escapeXml(sl)}</text>`
    );
    ty += 19;
  }

  const lastPt = projected[projected.length - 1];
  lines.push(
    `<text x="${infoX}" y="${y + 88}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11" fill="#8E9297">${escapeXml(`Dernière localisation connue : ${lastPt.city} (${lastPt.postalCode})`)}</text>`
  );

  return { svg: lines.join("\n"), height };
}

function wrapLines(text, maxChars, maxLines = 2) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines = [];
  let cur = "";

  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      cur = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  if (lines.length === maxLines) {
    const joined = lines.join(" ");
    if (joined.length < clean.length && !lines[maxLines - 1].endsWith("…")) {
      lines[maxLines - 1] = truncate(lines[maxLines - 1], maxChars);
    }
  }
  return lines;
}

/**
 * Génère une carte PNG moderne en dark-mode (style Discord) avec barre de progression,
 * chronologie sans aucun chevauchement, lieux, commentaires et encarts livraison/point relais.
 */
export async function generateTrackingCard(trackingData, packageName = null, { route = null, pickupCode = null } = {}) {
  const carrierMeta = getCarrierMeta(trackingData.carrier, trackingData.carrierLabel);
  const catMeta = CATEGORY_META[trackingData.category] || CATEGORY_META.in_transit;

  const events = (trackingData.events || []).slice(0, 8);
  const stepTotal = Math.max(1, Math.min(5, trackingData.stepTotal || 5));
  const stepId = Math.max(1, Math.min(stepTotal, trackingData.stepId || catMeta.defaultStep || 1));

  // Pré-calculer la géométrie exacte de chaque événement (zéro chevauchement garanti)
  const timelineX = CONTENT_LEFT + 14;
  const textX = CONTENT_LEFT + 38;
  const maxLabelChars = 62;
  const maxSubChars = 76;

  const eventLayouts = events.map((evt, idx) => {
    const isLatest = idx === 0;
    const labelLines = wrapLines(evt.label, maxLabelChars, 2);
    const metaParts = [];
    if (evt.date) metaParts.push(formatShortDateTimeFr(evt.date));
    if (evt.location) metaParts.push(evt.location);
    const metaText = truncate(metaParts.join("  •  "), maxSubChars);
    const detailText =
      Array.isArray(evt.details) && evt.details.length > 0
        ? truncate(evt.details[0], maxSubChars)
        : "";

    let height = labelLines.length * (isLatest ? 19 : 17) + 20;
    if (detailText) height += 16;
    height = Math.max(height, 44);

    return { evt, isLatest, labelLines, metaText, detailText, height };
  });

  // Calcul des blocs verticaux
  let cursorY = OUTER_PAD;
  const headerTop = cursorY + 26;
  cursorY = headerTop + (packageName ? 72 : 52);

  // Bloc barre de progression
  const progressY = cursorY + 6;
  cursorY = progressY + 52;

  // Mini-carte du parcours en France (si au moins 1 étape géolocalisée)
  const hasRouteMap = Boolean(route && Array.isArray(route.points) && route.points.length >= 1);
  const routeMapY = cursorY + 2;
  if (hasRouteMap) {
    cursorY = routeMapY + 114;
  }

  // Séparateur
  const sep1Y = cursorY + 4;
  cursorY = sep1Y + 22;

  // Timeline
  const timelineStartY = cursorY;
  if (eventLayouts.length === 0) {
    cursorY += 56;
  } else {
    for (const item of eventLayouts) {
      item.y = cursorY;
      cursorY += item.height + 10;
    }
  }

  // Encarts bas (Livraison en cours / Livraison / Point de retrait)
  const infoCards = [];
  if (!trackingData.isFinal && trackingData.category === "out_for_delivery") {
    const outParts = [];
    if (trackingData.meta?.deliverySlot) {
      outParts.push(`Créneau : ${trackingData.meta.deliverySlot}`);
    }
    if (trackingData.meta?.deliveryType) {
      outParts.push(trackingData.meta.deliveryType);
    }
    if (outParts.length === 0) {
      outParts.push(
        trackingData.carrier === "chronopost"
          ? "Tournée livreur en cours  •  Carte live disponible sur Chronopost"
          : "Votre colis est en tournée avec le livreur"
      );
    }
    infoCards.push({
      title: "LIVRAISON EN COURS AUJOURD'HUI",
      value: truncate(outParts.join("  •  "), 74),
      accent: "#38BDF8",
    });
  }

  if (trackingData.isFinal && trackingData.deliveryDate) {
    infoCards.push({
      title: "LIVRÉ LE",
      value: formatDateLongFr(trackingData.deliveryDate),
      accent: "#22C55E",
    });
  } else if (trackingData.estimatedDelivery) {
    const d = new Date(trackingData.estimatedDelivery);
    const formatted =
      !Number.isNaN(d.getTime()) && /\d{4}-\d{2}-\d{2}/.test(String(trackingData.estimatedDelivery))
        ? formatDateLongFr(d)
        : String(trackingData.estimatedDelivery);
    infoCards.push({
      title: "LIVRAISON ESTIMÉE",
      value: formatted,
      accent: carrierMeta.accentHex,
    });
  }

  if (trackingData.pickupPoint) {
    infoCards.push({
      title: "POINT DE RETRAIT",
      value: truncate(trackingData.pickupPoint, 74),
      accent: "#A855F7",
    });
  }

  if (pickupCode) {
    infoCards.push({
      title: "CODE DE RETRAIT / CHRONO PASS",
      value: truncate(pickupCode, 60),
      accent: "#F59E0B",
    });
  }

  const infoCardsStartY = cursorY + (infoCards.length > 0 ? 6 : 0);
  if (infoCards.length > 0) {
    cursorY = infoCardsStartY + infoCards.length * 58;
  }

  const footerY = cursorY + 22;
  const cardHeight = footerY - OUTER_PAD + 20;
  const totalHeight = cardHeight + OUTER_PAD * 2;

  const svg = [];
  svg.push(
    `<svg width="${CARD_WIDTH}" height="${totalHeight}" viewBox="0 0 ${CARD_WIDTH} ${totalHeight}" xmlns="http://www.w3.org/2000/svg">`
  );

  svg.push(`
    <defs>
      <linearGradient id="accentBar" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="${carrierMeta.colorHex}" />
        <stop offset="100%" stop-color="${carrierMeta.accentHex}" />
      </linearGradient>
      <clipPath id="cardClip">
        <rect x="${INNER_X}" y="${OUTER_PAD}" width="${INNER_W}" height="${cardHeight}" rx="16" />
      </clipPath>
    </defs>
  `);

  // Fond Discord dark
  svg.push(`<rect width="${CARD_WIDTH}" height="${totalHeight}" fill="#18191C" />`);

  // Carte principale
  svg.push(
    `<rect x="${INNER_X}" y="${OUTER_PAD}" width="${INNER_W}" height="${cardHeight}" rx="16" fill="#232428" stroke="#35373E" stroke-width="1.5" />`
  );

  // Bande d'accent supérieure parfaitement découpée aux coins arrondis
  svg.push(
    `<rect x="${INNER_X}" y="${OUTER_PAD}" width="${INNER_W}" height="6" fill="url(#accentBar)" clip-path="url(#cardClip)" />`
  );

  // Pill Transporteur
  const carrierUpper = escapeXml(truncate(carrierMeta.name.toUpperCase(), 26));
  const carrierPillW = Math.min(260, Math.max(92, carrierUpper.length * 8.2 + 26));
  svg.push(
    `<rect x="${CONTENT_LEFT}" y="${headerTop}" width="${carrierPillW}" height="24" rx="6" fill="${carrierMeta.colorHex}" fill-opacity="0.22" stroke="${carrierMeta.colorHex}" stroke-opacity="0.65" stroke-width="1" />`
  );
  svg.push(
    `<text x="${CONTENT_LEFT + 12}" y="${headerTop + 16}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" font-weight="700" fill="${carrierMeta.accentHex}" letter-spacing="1">${carrierUpper}</text>`
  );

  // Badge Statut à droite
  const badgeLabel = escapeXml(truncate(catMeta.labelFr.toUpperCase(), 28));
  const badgeW = Math.min(265, Math.max(100, badgeLabel.length * 7.6 + 28));
  const badgeX = CONTENT_RIGHT - badgeW;
  svg.push(
    `<rect x="${badgeX}" y="${headerTop}" width="${badgeW}" height="24" rx="12" fill="${catMeta.colorHex}" fill-opacity="0.18" stroke="${catMeta.colorHex}" stroke-opacity="0.65" stroke-width="1" />`
  );
  svg.push(
    `<text x="${badgeX + badgeW / 2}" y="${headerTop + 16}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11" font-weight="700" fill="${catMeta.colorHex}" text-anchor="middle">${badgeLabel}</text>`
  );

  // Numéro de suivi + Nom du colis
  const titleY = headerTop + 44;
  if (packageName) {
    svg.push(
      `<text x="${CONTENT_LEFT}" y="${titleY}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700" fill="#F2F3F5">${escapeXml(truncate(packageName, 44))}</text>`
    );
    svg.push(
      `<text x="${CONTENT_LEFT}" y="${titleY + 21}" font-family="Consolas, DejaVu Sans Mono, Liberation Mono, Menlo, monospace" font-size="13" fill="#949BA4">${escapeXml(trackingData.trackingId)}</text>`
    );
  } else {
    svg.push(
      `<text x="${CONTENT_LEFT}" y="${titleY}" font-family="Consolas, DejaVu Sans Mono, Liberation Mono, Menlo, monospace" font-size="19" font-weight="700" fill="#F2F3F5">${escapeXml(trackingData.trackingId)}</text>`
    );
  }

  // Barre de progression 5 étapes
  const barGap = 8;
  const totalBarW = CONTENT_RIGHT - CONTENT_LEFT;
  const segW = (totalBarW - barGap * (stepTotal - 1)) / stepTotal;
  const activeColor = trackingData.category === "exception" ? "#EF4444" : trackingData.isFinal ? "#22C55E" : carrierMeta.accentHex;

  for (let i = 0; i < stepTotal; i++) {
    const sx = CONTENT_LEFT + i * (segW + barGap);
    const filled = i < stepId;
    svg.push(
      `<rect x="${sx.toFixed(1)}" y="${progressY}" width="${segW.toFixed(1)}" height="8" rx="4" fill="${filled ? activeColor : "#383A40"}" />`
    );
    const lbl = STAGE_LABELS[i] || `Étape ${i + 1}`;
    svg.push(
      `<text x="${(sx + segW / 2).toFixed(1)}" y="${progressY + 25}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="10.5" font-weight="${filled ? "600" : "400"}" fill="${filled ? "#DBDEE1" : "#6D727B"}" text-anchor="middle">${escapeXml(lbl)}</text>`
    );
  }

  // Mini-carte du parcours en France
  if (hasRouteMap) {
    const rendered = renderFranceRouteSvg(
      route,
      CONTENT_LEFT,
      routeMapY,
      totalBarW,
      carrierMeta.accentHex,
      Boolean(trackingData.isFinal)
    );
    svg.push(rendered.svg);
  }

  // Séparateur
  svg.push(
    `<line x1="${CONTENT_LEFT}" y1="${sep1Y}" x2="${CONTENT_RIGHT}" y2="${sep1Y}" stroke="#35373E" stroke-width="1" />`
  );

  // Timeline des événements
  if (eventLayouts.length === 0) {
    svg.push(
      `<rect x="${CONTENT_LEFT}" y="${timelineStartY}" width="${totalBarW}" height="44" rx="10" fill="#2B2D31" />`
    );
    svg.push(
      `<text x="${CONTENT_LEFT + 16}" y="${timelineStartY + 26}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="13" fill="#B5BAC1">${escapeXml(truncate(trackingData.status || "En attente du premier scan du transporteur…", 78))}</text>`
    );
  } else {
    for (let i = 0; i < eventLayouts.length; i++) {
      const item = eventLayouts[i];
      const isLast = i === eventLayouts.length - 1;
      const dotY = item.y + 8;
      const dotR = item.isLatest ? 7 : 4.5;
      const dotColor = item.isLatest ? catMeta.colorHex : "#5C6068";

      // Ligne verticale reliant au point suivant
      if (!isLast) {
        const nextDotY = eventLayouts[i + 1].y + 8;
        svg.push(
          `<line x1="${timelineX}" y1="${dotY + dotR + 2}" x2="${timelineX}" y2="${nextDotY - 6}" stroke="#3B3D45" stroke-width="2" />`
        );
      }

      // Halo pour l'événement le plus récent
      if (item.isLatest) {
        svg.push(
          `<circle cx="${timelineX}" cy="${dotY}" r="12" fill="${dotColor}" fill-opacity="0.2" />`
        );
      }
      svg.push(`<circle cx="${timelineX}" cy="${dotY}" r="${dotR}" fill="${dotColor}" />`);
      if (item.isLatest) {
        svg.push(`<circle cx="${timelineX}" cy="${dotY}" r="2.8" fill="#FFFFFF" />`);
      }

      // Libellé (1 ou 2 lignes)
      let textCursor = item.y + 12;
      for (const line of item.labelLines) {
        svg.push(
          `<text x="${textX}" y="${textCursor}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="${item.isLatest ? "14" : "12.5"}" font-weight="${item.isLatest ? "700" : "500"}" fill="${item.isLatest ? "#F2F3F5" : "#C4C9CE"}">${escapeXml(line)}</text>`
        );
        textCursor += item.isLatest ? 19 : 17;
      }

      // Date + Lieu
      if (item.metaText) {
        svg.push(
          `<text x="${textX}" y="${textCursor}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" fill="#8E9297">${escapeXml(item.metaText)}</text>`
        );
        textCursor += 16;
      }

      // Commentaire / détail complémentaire
      if (item.detailText) {
        svg.push(
          `<text x="${textX}" y="${textCursor}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="11.5" font-style="italic" fill="#99AAB5">${escapeXml(item.detailText)}</text>`
        );
      }
    }
  }

  // Encarts bas (Livraison / Point de retrait)
  let boxY = infoCardsStartY;
  for (const card of infoCards) {
    svg.push(
      `<rect x="${CONTENT_LEFT}" y="${boxY}" width="${totalBarW}" height="48" rx="10" fill="#2B2D31" stroke="${card.accent}" stroke-opacity="0.45" stroke-width="1" />`
    );
    svg.push(
      `<rect x="${CONTENT_LEFT}" y="${boxY}" width="4" height="48" rx="2" fill="${card.accent}" />`
    );
    svg.push(
      `<text x="${CONTENT_LEFT + 16}" y="${boxY + 17}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="10" font-weight="700" fill="${card.accent}" letter-spacing="0.8">${escapeXml(card.title)}</text>`
    );
    svg.push(
      `<text x="${CONTENT_LEFT + 16}" y="${boxY + 36}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="13.5" font-weight="600" fill="#F2F3F5">${escapeXml(card.value)}</text>`
    );
    boxY += 58;
  }

  // Pied de page
  const totalCount = trackingData.events?.length || 0;
  const shownNote = totalCount > events.length ? `  •  ${events.length}/${totalCount} dernières étapes` : "";
  const footerText = `Package Tracker  •  Mis à jour le ${formatShortDateTimeFr(new Date())}${shownNote}`;
  svg.push(
    `<text x="${CARD_WIDTH / 2}" y="${footerY}" font-family="Segoe UI, Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#6D727B" text-anchor="middle">${escapeXml(footerText)}</text>`
  );

  svg.push("</svg>");

  return sharp(Buffer.from(svg.join("\n"))).png().toBuffer();
}
