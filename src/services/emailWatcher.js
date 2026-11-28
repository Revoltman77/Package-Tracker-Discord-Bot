import { ImapFlow } from "imapflow";
import { config } from "../config.js";
import {
  findActivePackage,
  hasAnyPackageWithTrackingId,
  isEmailProcessed,
  markEmailProcessed,
  setPackagePickupCode,
} from "../database.js";
import {
  classifyTrackingNumber,
  looksLikeTrackingId,
  normalizeTrackingId,
} from "../trackers/detector.js";
import { cleanWhitespace, truncate } from "../utils/format.js";
import { logger } from "../utils/logger.js";

const SHIPPING_CONTEXT_RE =
  /\b(colis|suivi|suivre|exp[ée]di[ée]|exp[ée]dition|livraison|livreur|transporteur|acheminement|point\s+relais|relais\s+pickup|point\s+de\s+retrait|consigne|locker|chrono\s*pass|chronopost|colissimo|la\s*poste|colis\s*priv[ée]|mondial\s*relay|relais\s*colis|vinted\s*go|gls|dpd|dhl|ups|fedex|cainiao|bpost|postnl|tracking|shipment|shipped|parcel|delivery|out\s+for\s+delivery|dispatched)\b/i;

const GENERIC_CARRIER_SENDERS_RE =
  /\b(chronopost|colissimo|la\s*poste|laposte|colis\s*priv[ée]|mondial\s*relay|relais\s*colis|vinted\s*go|gls|dpd|dhl|ups|fedex|cainiao|bpost|postnl|pickup|no-?reply|ne\s*pas\s*r[ée]pondre|notifications?|service\s*client|tracking|suivi|livraison|support|contact|info)\b/i;

const URL_TRACKING_PATTERNS = [
  /[?&](?:code|listeNumerosLT|trackingNumber|tracking-id|tracknum|trknbr|match|mailNoList|numeroExpedition|numColis|itemCode|itemIdentifier|barcodes|nums|parcelNumber|idShip)=([A-Za-z0-9]{8,34})/gi,
  /\/(?:trace|tracking|suivi|track)\/([A-Za-z0-9]{8,34})(?:[/?#"'\s]|$)/gi,
  /#nums=([A-Za-z0-9]{8,34})/gi,
];

const PICKUP_CODE_PATTERNS = [
  /(?:chrono\s*pass|code\s+(?:de\s+)?retrait|code\s+pin|code\s+s[ée]curis[ée]|code\s+secret|code\s+(?:casier|consigne|locker)|pin\s+code)\s*(?:est\s*)?[:\-–—]?\s*([A-Z0-9]{4,8})\b/i,
];

function decodeQuotedPrintable(input) {
  const unfolded = String(input || "").replace(/=\r?\n/g, "");
  // Décoder chaque séquence contiguë de =XX en UTF-8 réel (ex: =C3=A9 -> "é")
  return unfolded.replace(/(?:=[0-9A-Fa-f]{2})+/g, (seq) => {
    const bytes = [];
    for (let i = 0; i < seq.length; i += 3) {
      bytes.push(parseInt(seq.slice(i + 1, i + 3), 16));
    }
    return Buffer.from(bytes).toString("utf-8");
  });
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/**
 * Extrait un texte exploitable + les URLs d'une source RFC822 brute (multipart/plain/html/base64/quoted-printable).
 */
export function extractTextFromRawEmail(rawSource) {
  const raw = Buffer.isBuffer(rawSource) ? rawSource.toString("utf-8") : String(rawSource || "");
  if (!raw) return { text: "", html: "" };

  const headerEnd = raw.search(/\r?\n\r?\n/);
  const headers = headerEnd >= 0 ? raw.slice(0, headerEnd) : "";
  const body = headerEnd >= 0 ? raw.slice(headerEnd + 2) : raw;

  const boundaryMatch = headers.match(/boundary=["']?([^"';\r\n]+)["']?/i);
  const parts = boundaryMatch
    ? body.split(`--${boundaryMatch[1]}`).slice(1)
    : [`${headers}\n\n${body}`];

  const plainChunks = [];
  const htmlChunks = [];

  for (const part of parts) {
    if (!part || part.trim() === "--") continue;
    const sepIdx = part.search(/\r?\n\r?\n/);
    const partHeaders = sepIdx >= 0 ? part.slice(0, sepIdx) : "";
    let partBody = sepIdx >= 0 ? part.slice(sepIdx + 2) : part;

    const ct = (partHeaders.match(/content-type:\s*([^;\r\n]+)/i)?.[1] || "text/plain").toLowerCase();
    const enc = (partHeaders.match(/content-transfer-encoding:\s*([^\r\n]+)/i)?.[1] || "").trim().toLowerCase();

    if (ct.startsWith("multipart/")) {
      const nested = extractTextFromRawEmail(part);
      if (nested.text) plainChunks.push(nested.text);
      if (nested.html) htmlChunks.push(nested.html);
      continue;
    }

    if (!ct.startsWith("text/")) continue;

    if (enc === "base64") {
      try {
        partBody = Buffer.from(partBody.replace(/\s+/g, ""), "base64").toString("utf-8");
      } catch {
        continue;
      }
    } else if (enc === "quoted-printable") {
      partBody = decodeQuotedPrintable(partBody);
    }

    if (ct.includes("html")) {
      htmlChunks.push(partBody);
    } else {
      plainChunks.push(partBody);
    }
  }

  return {
    text: plainChunks.join("\n"),
    html: htmlChunks.join("\n"),
  };
}

function stripHtmlKeepingLinks(html) {
  if (!html) return "";
  const links = [];
  const withLinks = String(html).replace(/href=["']([^"']+)["']/gi, (_, url) => {
    links.push(decodeHtmlEntities(url));
    return " ";
  });
  const stripped = decodeHtmlEntities(
    withLinks
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
  return `${stripped}\n${links.join("\n")}`;
}

export function extractPickupCodeFromText(text) {
  const clean = String(text || "");
  for (const rx of PICKUP_CODE_PATTERNS) {
    const m = clean.match(rx);
    if (m && m[1] && /\d/.test(m[1])) {
      return m[1].toUpperCase();
    }
  }
  return null;
}

function inferMerchantNameFromEmail(fromName, fromAddress, subject) {
  const cleanedFrom = cleanWhitespace(
    String(fromName || "")
      .replace(/["'<>]/g, "")
      .replace(/\s*\([^)]*\)/g, "")
  );

  if (cleanedFrom && cleanedFrom.length >= 2 && !GENERIC_CARRIER_SENDERS_RE.test(cleanedFrom)) {
    return truncate(cleanedFrom, 45);
  }

  // Essayer d'extraire un nom de boutique dans le sujet (ex: "Votre commande LDLC a été expédiée")
  const subjMatch = String(subject || "").match(
    /(?:commande|colis|envoi)\s+(?:chez\s+|de\s+)?([A-Z0-9][A-Za-z0-9&.\-\s]{2,26}?)(?:\s+(?:est|a\s+[ée]t[ée]|en\s+cours|n°|#|:|-))/i
  );
  if (subjMatch && !GENERIC_CARRIER_SENDERS_RE.test(subjMatch[1])) {
    return truncate(cleanWhitespace(subjMatch[1]), 45);
  }

  const domain = String(fromAddress || "").toLowerCase().split("@")[1] || "";
  const baseDomain = domain.split(".").slice(-2, -1)[0] || "";
  if (
    baseDomain &&
    baseDomain.length >= 3 &&
    !GENERIC_CARRIER_SENDERS_RE.test(baseDomain) &&
    !["gmail", "outlook", "hotmail", "yahoo", "orange", "free", "icloud", "sfr", "live"].includes(baseDomain)
  ) {
    return baseDomain.charAt(0).toUpperCase() + baseDomain.slice(1);
  }

  return null;
}

/**
 * Analyse un e-mail (sujet, expéditeur, texte/HTML) pour extraire en toute sécurité
 * les numéros de suivi, un éventuel code de retrait (Chrono Pass / PIN) et le nom du marchand.
 */
export function extractTrackingFromEmail({ subject = "", fromName = "", fromAddress = "", text = "", html = "" }) {
  const combinedText = `${subject}\n${text || ""}\n${stripHtmlKeepingLinks(html)}`;
  const fullContext = `${fromName} ${fromAddress} ${combinedText}`;

  if (!SHIPPING_CONTEXT_RE.test(fullContext)) {
    return { isShippingEmail: false, trackingIds: [], pickupCode: null, suggestedName: null };
  }

  const found = new Map(); // trackingId -> { trackingId, carrier, confidence, fromUrl }

  // 1. Extraire en priorité depuis les URLs de suivi (très haute fiabilité)
  for (const rx of URL_TRACKING_PATTERNS) {
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(combinedText)) !== null) {
      const candidate = normalizeTrackingId(m[1]);
      if (!looksLikeTrackingId(candidate)) continue;
      const cls = classifyTrackingNumber(candidate);
      found.set(candidate, {
        trackingId: candidate,
        carrier: cls.bestGuess?.carrier || "unknown",
        confidence: "high",
        fromUrl: true,
      });
    }
  }

  // 2. Extraire depuis le corps / sujet (uniquement motifs transporteurs haute/moyenne confiance pour éviter les faux positifs)
  const tokenRegex = /\b[A-Za-z0-9][A-Za-z0-9\-]{7,33}\b/g;
  let tm;
  while ((tm = tokenRegex.exec(combinedText)) !== null) {
    const rawTok = tm[0];
    if (rawTok.includes("-") && rawTok.split("-").length > 3) continue;
    const candidate = normalizeTrackingId(rawTok);
    if (found.has(candidate) || !looksLikeTrackingId(candidate)) continue;

    const cls = classifyTrackingNumber(candidate);
    if (!cls.bestGuess) continue;

    // Éviter les nombres purement numériques courts qui sont souvent des numéros de commande ou de facture
    const isPureDigits = /^\d+$/.test(candidate);
    if (cls.bestGuess.confidence === "high" && !isPureDigits) {
      found.set(candidate, {
        trackingId: candidate,
        carrier: cls.bestGuess.carrier,
        confidence: "high",
        fromUrl: false,
      });
    } else if (cls.bestGuess.confidence === "medium" && !isPureDigits) {
      // Vérifier qu'un mot-clé de suivi apparaît à proximité (±80 caractères)
      const start = Math.max(0, tm.index - 80);
      const end = Math.min(combinedText.length, tm.index + rawTok.length + 80);
      const neighborhood = combinedText.slice(start, end);
      if (/\b(suivi|tracking|colis|num[ée]ro|n°|envoi|skybill|chronopost|colissimo|colis\s*priv[ée]|la\s*poste)\b/i.test(neighborhood)) {
        found.set(candidate, {
          trackingId: candidate,
          carrier: cls.bestGuess.carrier,
          confidence: "medium",
          fromUrl: false,
        });
      }
    }
  }

  const pickupCode = extractPickupCodeFromText(combinedText);
  const suggestedName = inferMerchantNameFromEmail(fromName, fromAddress, subject);

  return {
    isShippingEmail: true,
    trackingIds: [...found.values()].slice(0, 5),
    pickupCode,
    suggestedName,
  };
}

let imapRunning = false;

/**
 * Interroge la boîte IMAP configurée (Gmail, Outlook, Yahoo, iCloud, Orange, Free...)
 * en lecture seule (ne marque pas les e-mails comme lus par défaut) et ajoute automatiquement les colis trouvés.
 */
export async function pollImapForPackages(
  discordClient,
  { cfg = config, registerFn = null, registerPendingFn = null, buildMsgFn = null, buildCardFn = null } = {}
) {
  if (!cfg.imap?.enabled) {
    return { skipped: true, reason: "IMAP désactivé" };
  }
  if (!cfg.imap.targetUserId) {
    return { skipped: true, reason: "IMAP_TARGET_USER_ID / OWNER_ID manquant" };
  }
  if (imapRunning) {
    return { skipped: true, reason: "Synchronisation IMAP déjà en cours" };
  }

  imapRunning = true;
  const stats = { checked: 0, added: 0, codesUpdated: 0, errors: 0 };

  const imapClient = new ImapFlow({
    host: cfg.imap.host,
    port: cfg.imap.port,
    secure: cfg.imap.secure,
    auth: {
      user: cfg.imap.user,
      pass: cfg.imap.pass,
    },
    logger: false,
  });

  try {
    await imapClient.connect();
    const lock = await imapClient.getMailboxLock(cfg.imap.mailbox || "INBOX");

    try {
      const uidValidity = String(imapClient.mailbox?.uidValidity || "0");
      const sinceDate = new Date(Date.now() - (cfg.imap.lookbackDays || 3) * 86_400_000);
      const uids = await imapClient.search({ since: sinceDate }, { uid: true });
      const recentUids = (uids || []).slice(-40);

      for (const uid of recentUids) {
        const msgKey = `${cfg.imap.mailbox}:${uidValidity}:${uid}`;
        if (isEmailProcessed(msgKey)) continue;

        stats.checked++;
        const message = await imapClient.fetchOne(
          uid,
          { envelope: true, source: true },
          { uid: true }
        );
        if (!message) continue;

        const env = message.envelope || {};
        const subject = env.subject || "";
        const firstFrom = env.from?.[0] || {};
        const fromName = firstFrom.name || "";
        const fromAddress = firstFrom.address || "";

        const { text, html } = extractTextFromRawEmail(message.source);
        const extracted = extractTrackingFromEmail({
          subject,
          fromName,
          fromAddress,
          text,
          html,
        });

        const foundIds = extracted.trackingIds.map((t) => t.trackingId);
        markEmailProcessed(msgKey, {
          mailbox: cfg.imap.mailbox,
          subject,
          fromAddr: fromAddress,
          foundIds,
        });

        if (!extracted.isShippingEmail || extracted.trackingIds.length === 0) {
          continue;
        }

        const userId = cfg.imap.targetUserId;
        const discordUser = discordClient ? await discordClient.users.fetch(userId).catch(() => null) : null;

        for (const item of extracted.trackingIds) {
          // 1. Si le colis est déjà actif et que l'e-mail contient un code retrait (ex: Chrono Pass), l'attacher automatiquement !
          const active = findActivePackage(userId, item.trackingId);
          if (active) {
            if (extracted.pickupCode && active.pickup_code !== extracted.pickupCode) {
              setPackagePickupCode(active.id, extracted.pickupCode);
              stats.codesUpdated++;
              if (discordUser) {
                await discordUser
                  .send(
                    `🔑 **Code de retrait détecté automatiquement par e-mail** pour **${active.name || active.tracking_id}** (\`#${active.id}\`) : \`${extracted.pickupCode}\``
                  )
                  .catch(() => {});
              }
            }
            continue;
          }

          // Ne pas ré-ajouter un colis déjà archivé / livré précédemment
          if (hasAnyPackageWithTrackingId(userId, item.trackingId)) {
            continue;
          }

          // 2. Nouveau colis détecté !
          try {
            if (!registerFn) continue;
            let res = await registerFn(userId, item.trackingId, {
              name: extracted.suggestedName,
              pickupCode: extracted.pickupCode,
              source: "email",
            });

            // Si pas encore scanné mais extrait d'une URL ou format haute confiance -> suivre en attente
            if (res.outcome === "not_found" && registerPendingFn && (item.fromUrl || item.confidence === "high")) {
              res = await registerPendingFn(
                userId,
                item.trackingId,
                res.detection?.guessedCarrier || item.carrier || "unknown",
                extracted.suggestedName,
                null,
                { pickupCode: extracted.pickupCode, source: "email" }
              );
            }

            if (res.outcome === "added") {
              stats.added++;
              logger.info(
                "IMAP",
                `Colis auto-importé depuis e-mail : ${item.trackingId} (${extracted.suggestedName || "sans nom"})`
              );
              if (discordUser && buildMsgFn) {
                const cardBuf = res.cardBuffer || (buildCardFn ? await buildCardFn(res.trackingData, res.pkg.name, { pickupCode: res.pkg.pickup_code }) : null);
                const payload = buildMsgFn(res.pkg, res.trackingData, {
                  mode: "added",
                  cardBuffer: cardBuf,
                });
                const codeNote = extracted.pickupCode ? ` · 🔑 Code : \`${extracted.pickupCode}\`` : "";
                payload.content = `📧 **Nouveau colis détecté dans tes e-mails** (*${truncate(subject || fromName || "Expédition", 70)}*)${codeNote}`;
                await discordUser.send(payload).catch(() => {});
              }
            }
          } catch (err) {
            stats.errors++;
            logger.warn("IMAP", `Erreur import ${item.trackingId}: ${err.message}`);
          }
        }

        if (cfg.imap.markSeen) {
          await imapClient.messageFlagsAdd(uid, ["\\Seen"], { uid: true }).catch(() => {});
        }
      }
    } finally {
      lock.release();
    }
  } catch (err) {
    stats.errors++;
    logger.warn("IMAP", `Erreur synchronisation boîte ${cfg.imap.host}: ${err.message}`);
    return { ok: false, error: err.message, stats };
  } finally {
    imapRunning = false;
    await imapClient.logout().catch(() => {});
  }

  if (stats.added > 0 || stats.codesUpdated > 0) {
    logger.info(
      "IMAP",
      `Sync terminée (${stats.checked} e-mail(s) analysé(s), ${stats.added} colis ajouté(s), ${stats.codesUpdated} code(s) mis à jour)`
    );
  }
  return { ok: true, stats };
}
