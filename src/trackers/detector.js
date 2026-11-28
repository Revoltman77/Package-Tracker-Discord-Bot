import { cleanWhitespace } from "../utils/format.js";

/**
 * Règles heuristiques de reconnaissance de transporteur à partir du format du numéro de suivi.
 */
const CARRIER_PATTERNS = [
  {
    carrier: "ups",
    confidence: "high",
    regex: /^1Z[A-Z0-9]{16}$/,
    reason: "Format UPS (1Z + 16 caractères)",
  },
  {
    carrier: "postnl",
    confidence: "high",
    regex: /^3S[A-Z0-9]{11,15}$/,
    reason: "Format PostNL (3S...)",
  },
  {
    carrier: "bpost",
    confidence: "high",
    regex: /^(3232\d{20}|(EA|CE|CD|EE|RR|CP)\d{9}BE)$/,
    reason: "Format bpost (Belgique)",
  },
  {
    carrier: "amazon",
    confidence: "high",
    regex: /^(TBA|TBM|TBC)\d{10,}$|^FR[A-Z0-9]{10,14}$/,
    reason: "Format Amazon Logistics",
  },
  {
    carrier: "cainiao",
    confidence: "high",
    regex: /^(LP\d{14,20}|CAINIAO[A-Z0-9]{6,}|CN[A-Z]{2}\d{10,}|YT\d{16}|SY\d{11,16}|4PX\d{10,}|UJ\d{9}CN|LV\d{9}CN|UG\d{9}CN|SF\d{13})$/,
    reason: "Format Cainiao / AliExpress / International Chine",
  },
  {
    carrier: "chronopost",
    confidence: "high",
    regex: /^(SR|MF|XW|XY|XZ|XT|XS|XP|XH|XE|EE|EF|EG|EH|EK|EL|EM|EN|EP|EQ|ER|ES|ET|EU|EV|EW|EX|EY|EZ|FR|CH|DR|SF|PC|JD|AA|AB|BA|BB|CA|CB|DA|DB)[0-9]{9}[A-Z]{2}$/,
    reason: "Format Chronopost (13 caractères, 2 lettres + 9 chiffres + 2 lettres)",
  },
  {
    carrier: "chronopost",
    confidence: "medium",
    regex: /^[A-Z]{2}\d{11}[A-Z]{2}$/,
    reason: "Format Chronopost étendu (15 caractères)",
  },
  {
    carrier: "colissimo",
    confidence: "high",
    regex: /^([6-9][A-Z]|CC|CE|CF|CI|CK|CM|CP|CW|CY|LA)\d{11}$/,
    reason: "Format Colissimo (préfixe Colissimo + 11 chiffres)",
  },
  {
    carrier: "colisprive",
    confidence: "medium",
    regex: /^((?:HS|2R)[A-Z0-9]{8,14}|(?:A|B|C|Q|P)\d{11}|(?:5|6|8|9)\d{11})$/,
    reason: "Format Colis Privé (12 caractères)",
  },
  {
    carrier: "laposte",
    confidence: "high",
    regex: /^[1-5][A-Z]\d{11}$/,
    reason: "Format La Poste (Lettre suivie / Recommandé / Courrier)",
  },
  {
    carrier: "laposte",
    confidence: "medium",
    regex: /^[A-Z]{2}\d{9}[A-Z]{2}$/,
    reason: "Format postal international UPU S10 (La Poste / Chronopost)",
  },
  {
    carrier: "dhl",
    confidence: "high",
    regex: /^(JJD\d{16,22}|JD\d{18}|0034\d{16}|GM\d{16,20}|LX\d{9}DE)$/,
    reason: "Format DHL Express / Paket / eCommerce",
  },
  {
    carrier: "dpd",
    confidence: "medium",
    regex: /^\d{14}[A-Z]?$/,
    reason: "Format DPD (14 chiffres)",
  },
  {
    carrier: "gls",
    confidence: "medium",
    regex: /^\d{11,12}$/,
    reason: "Format GLS (11-12 chiffres)",
  },
  {
    carrier: "dhl",
    confidence: "low",
    regex: /^\d{10}$/,
    reason: "Format DHL Express (10 chiffres)",
  },
  {
    carrier: "mondialrelay",
    confidence: "medium",
    regex: /^\d{8}$/,
    reason: "Format Mondial Relay (8 chiffres)",
  },
  {
    carrier: "fedex",
    confidence: "low",
    regex: /^(\d{12}|\d{15}|\d{20}|\d{22})$/,
    reason: "Format FedEx",
  },
  {
    carrier: "colisprive",
    confidence: "low",
    regex: /^[A-Z0-9]{12,17}$/,
    reason: "Format alphanumérique (Colis Privé / Colissimo / GLS)",
  },
];

/**
 * Classifie un numéro de suivi par motif et retourne les transporteurs candidats + ordre de sondage des providers.
 */
export function classifyTrackingNumber(rawTrackingId) {
  const id = normalizeTrackingId(rawTrackingId);
  const matches = [];
  const seen = new Set();

  for (const rule of CARRIER_PATTERNS) {
    if (rule.regex.test(id) && !seen.has(rule.carrier)) {
      seen.add(rule.carrier);
      matches.push({
        carrier: rule.carrier,
        confidence: rule.confidence,
        reason: rule.reason,
      });
    }
  }

  // Construire l'ordre optimal des providers live à interroger
  const providerOrder = [];
  const pushProvider = (p) => {
    if (!providerOrder.includes(p)) providerOrder.push(p);
  };

  const matchedCarriers = new Set(matches.map((m) => m.carrier));

  // Priorité selon les motifs détectés
  if (matchedCarriers.has("chronopost")) {
    pushProvider("chronopost_ws");
    pushProvider("laposte_ssu");
  }
  if (matchedCarriers.has("colissimo") || matchedCarriers.has("laposte")) {
    pushProvider("laposte_ssu");
    pushProvider("chronopost_ws");
  }
  if (matchedCarriers.has("cainiao")) {
    pushProvider("cainiao");
    pushProvider("laposte_ssu");
  }
  if (matchedCarriers.has("colisprive")) {
    pushProvider("colisprive");
  }
  if (matchedCarriers.has("gls")) {
    pushProvider("gls");
  }
  if (matchedCarriers.has("bpost")) {
    pushProvider("bpost");
    pushProvider("laposte_ssu");
  }
  if (matchedCarriers.has("postnl")) {
    pushProvider("postnl");
  }
  if (matchedCarriers.has("dhl")) {
    pushProvider("dhl_api");
  }

  // Toujours ajouter les autres providers gratuits en fallback (un colis chinois ou européen peut être suivi chez plusieurs)
  pushProvider("laposte_ssu");
  pushProvider("chronopost_ws");
  pushProvider("colisprive");
  pushProvider("gls");
  pushProvider("cainiao");
  pushProvider("bpost");
  pushProvider("postnl");
  pushProvider("dhl_api");
  pushProvider("track17");

  return {
    trackingId: id,
    guesses: matches,
    bestGuess: matches[0] || null,
    providerOrder,
  };
}

export function normalizeTrackingId(input) {
  return String(input || "")
    .trim()
    .replace(/[\s\u00A0\-_.,;:'"`()[\]{}]/g, "")
    .toUpperCase();
}

const URL_TRACKING_EXTRACTORS = [
  /[?&](?:code|listeNumerosLT|trackingNumber|tracking-id|tracknum|trknbr|match|mailNoList|numeroExpedition|numColis|itemCode|itemIdentifier|barcodes|nums)=([A-Za-z0-9]{8,34})/i,
  /\/trace\/([A-Za-z0-9]{8,34})/i,
  /\/tracking\/([A-Za-z0-9]{8,34})/i,
  /#nums=([A-Za-z0-9]{8,34})/i,
];

const IGNORED_DM_KEYWORDS = new Set([
  "liste", "list", "colis", "mescolis", "suivis", "suivi",
  "aide", "help", "?", "commandes", "cmds",
  "refresh", "actualiser", "actu", "check", "verif", "verifier", "maj",
  "historique", "archives", "archive", "livres", "livrés",
  "supprimer", "suppr", "delete", "del", "stop", "retirer", "remove",
  "renommer", "rename", "nom", "name",
  "transporteur", "carrier", "changer", "modifier", "fix",
  "cp", "codepostal", "postal",
  "code", "pin", "chronopass", "retrait",
  "stats", "statistiques", "sante", "santé", "health",
  "emails", "email", "mail", "mails", "imap", "brief", "briefing",
  "tester", "test", "export", "exporter", "csv",
  "ping", "status", "statut", "info", "infos",
  "bonjour", "salut", "coucou", "hello", "hey", "merci", "ok", "oui", "non",
]);

/**
 * Vérifie si un token ressemble réellement à un numéro de suivi (et non à un mot courant ou un numéro de téléphone).
 */
export function looksLikeTrackingId(rawToken) {
  const token = normalizeTrackingId(rawToken);
  if (token.length < 8 || token.length > 34) return false;
  if (!/^[A-Z0-9]+$/.test(token)) return false;

  // Doit contenir au moins 4 chiffres (les vrais numéros de suivi contiennent majoritairement des chiffres)
  const digitCount = (token.match(/\d/g) || []).length;
  if (digitCount < 4) return false;

  // Éviter les numéros de téléphone français 06/07 (10 chiffres commençant par 06 ou 07)
  if (/^0[67]\d{8}$/.test(token)) return false;

  // Éviter les dates pures DDMMYYYY / YYYYMMDD
  if (/^(19|20)\d{6}$/.test(token) || /^[0-3]\d[01]\d(19|20)\d{2}$/.test(token)) return false;

  // Éviter les Discord snowflakes (17-19 chiffres purs commençant par 1-9, sauf s'ils correspondent à un format connu)
  if (/^\d{17,19}$/.test(token)) return false;

  return true;
}

/**
 * Extrait une ou plusieurs demandes de suivi ({ trackingId, postalCode, name }) depuis un message MP libre.
 * Supporte :
 *   - "AB123456789FR"
 *   - "AB123456789FR Clavier mécanique"
 *   - "AB123456789FR - Clavier mécanique"
 *   - "Q12345678901 75001 Chaussures"
 *   - "https://www.laposte.fr/outils/suivre-vos-envois?code=6A12345678901 Clavier"
 *   - Plusieurs lignes avec un colis par ligne
 */
export function extractTrackingRequestsFromText(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];

  const firstWord = text.split(/\s+/)[0].toLowerCase();
  if (IGNORED_DM_KEYWORDS.has(firstWord)) return [];

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results = [];
  const seenIds = new Set();

  for (const line of lines) {
    // 1. Tenter d'extraire depuis une URL collée
    let extractedId = null;
    let remainingText = line;

    const urlMatch = line.match(/https?:\/\/\S+/i);
    if (urlMatch) {
      const url = urlMatch[0];
      for (const rx of URL_TRACKING_EXTRACTORS) {
        const m = url.match(rx);
        if (m && looksLikeTrackingId(m[1])) {
          extractedId = normalizeTrackingId(m[1]);
          remainingText = line.replace(url, "").trim();
          break;
        }
      }
    }

    // 2. Sinon, chercher le premier token qui ressemble à un numéro de suivi sur la ligne
    if (!extractedId) {
      const tokens = line.split(/\s+/);
      for (let i = 0; i < tokens.length; i++) {
        const cleaned = tokens[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
        if (looksLikeTrackingId(cleaned)) {
          extractedId = normalizeTrackingId(cleaned);
          const rest = [...tokens.slice(0, i), ...tokens.slice(i + 1)].join(" ");
          remainingText = rest;
          break;
        }
      }
    }

    if (extractedId && !seenIds.has(extractedId)) {
      seenIds.add(extractedId);

      // Extraire un éventuel code postal français (5 chiffres isolés, ex: "Q12345678901 75001 Chaussures")
      let postalCode = null;
      const cpMatch = remainingText.match(/(?:^|\s)(?:cp\s*[:=]?\s*)?(\d{5})(?=\s|$)/i);
      if (cpMatch) {
        postalCode = cpMatch[1];
        remainingText = remainingText.replace(cpMatch[0], " ").trim();
      }

      const cleanedName = cleanWhitespace(
        remainingText.replace(/^[\-–—:|/]+/, "").replace(/[\-–—:|/]+$/, "")
      );
      results.push({
        trackingId: extractedId,
        postalCode,
        name: cleanedName.length >= 2 && cleanedName.length <= 80 ? cleanedName : null,
      });
    }
  }

  return results;
}
