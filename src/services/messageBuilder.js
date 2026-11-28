import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import {
  buildCarrierLiveMapUrl,
  buildCarrierTrackingUrl,
  buildGoogleMapsDirectionsUrl,
  config,
  getCarrierMeta,
} from "../config.js";
import { CATEGORY_META } from "../trackers/types.js";
import {
  buildProgressBar,
  formatDateLongFr,
  formatDiscordTimestamp,
  formatShortDateTimeFr,
  truncate,
} from "../utils/format.js";

function getEmbedColor(trackingData) {
  if (trackingData.category === "exception") return 0xef4444;
  if (trackingData.isFinal || trackingData.category === "delivered") return 0x22c55e;
  if (trackingData.category === "pickup_ready") return 0xa855f7;
  return getCarrierMeta(trackingData.carrier, trackingData.carrierLabel).colorInt;
}

function formatEventBullet(evt, isNewest = false) {
  const icon = isNewest ? "🟢" : "▫️";
  const datePart = evt.date ? `**${formatShortDateTimeFr(evt.date)}**` : "**Date inconnue**";
  const locPart = evt.location ? ` — *${truncate(evt.location, 55)}*` : "";
  const detailPart =
    Array.isArray(evt.details) && evt.details.length > 0
      ? `\n　↳ *${truncate(evt.details[0], 110)}*`
      : "";
  return `${icon} ${datePart} : ${truncate(evt.label, 140)}${locPart}${detailPart}`;
}

/**
 * Construit le message complet (contenu push + embed + image PNG + boutons interactifs)
 * pour un colis ajouté, mis à jour, consulté ou vérifié.
 */
export function buildPackageMessage(pkg, trackingData, { mode = "view", changes = null, cardBuffer = null } = {}) {
  const carrierMeta = getCarrierMeta(trackingData.carrier, trackingData.carrierLabel);
  const catMeta = CATEGORY_META[trackingData.category] || CATEGORY_META.in_transit;
  const trackingUrl = buildCarrierTrackingUrl(
    trackingData.carrier,
    trackingData.trackingId,
    trackingData.trackingUrl
  );

  const imgName = `suivi-${trackingData.trackingId}.png`;
  const files = cardBuffer ? [new AttachmentBuilder(cardBuffer, { name: imgName })] : [];

  const titlePrefix = pkg?.name ? `${pkg.name} — ` : "";
  const embed = new EmbedBuilder()
    .setColor(getEmbedColor(trackingData))
    .setAuthor({ name: `${carrierMeta.emoji} ${carrierMeta.name}` })
    .setTitle(`${titlePrefix}${trackingData.trackingId}`)
    .setURL(trackingUrl)
    .setTimestamp();

  const stepId = trackingData.stepId || catMeta.defaultStep || 1;
  const stepTotal = trackingData.stepTotal || 5;
  const progressBar = buildProgressBar(stepId, stepTotal, trackingData.category === "exception");

  const descParts = [
    `${catMeta.emoji} **${trackingData.status}**`,
    `${progressBar}  \`Étape ${stepId}/${stepTotal}\` — *${catMeta.labelFr}*`,
  ];

  const isOutForDelivery = trackingData.category === "out_for_delivery" && !trackingData.isFinal;
  const liveMapUrl = isOutForDelivery
    ? buildCarrierLiveMapUrl(trackingData.carrier, trackingData.trackingId)
    : null;

  if (pkg?.id) {
    const intervalText = isOutForDelivery
      ? `⚡ Suivi rapide jour J : toutes les **${config.deliveryCheckIntervalMinutes} min**`
      : `Vérification auto toutes les **${config.checkIntervalMinutes} min**`;
    descParts.push(`ID suivi : \`#${pkg.id}\` · ${intervalText}`);
  }

  embed.setDescription(descParts.join("\n"));

  // Section dédiée aux nouveautés détectées lors d'une mise à jour
  if (mode === "update" && changes?.hasChanges) {
    const newsLines = [];
    if (changes.summaryLines?.length > 0) {
      newsLines.push(...changes.summaryLines);
    }
    if (changes.newEvents?.length > 1) {
      newsLines.push("");
      for (const evt of changes.newEvents.slice(-5).reverse()) {
        newsLines.push(formatEventBullet(evt, true));
      }
    } else if (changes.newEvents?.length === 1 && changes.newEvents[0].details?.length > 0) {
      newsLines.push(`↳ *${changes.newEvents[0].details.join(" · ")}*`);
    }

    embed.addFields({
      name: "🔔 Ce qui vient de changer",
      value: truncate(newsLines.join("\n"), 1020),
      inline: false,
    });
  }

  // Dates & livraison
  if (trackingData.isFinal && trackingData.deliveryDate) {
    embed.addFields({
      name: "✅ Livré le",
      value: `${formatDateLongFr(trackingData.deliveryDate)} (${formatDiscordTimestamp(trackingData.deliveryDate, "R")})`,
      inline: true,
    });
  } else if (trackingData.estimatedDelivery) {
    const d = new Date(trackingData.estimatedDelivery);
    const val =
      !Number.isNaN(d.getTime()) && /\d{4}-\d{2}-\d{2}/.test(String(trackingData.estimatedDelivery))
        ? formatDateLongFr(d)
        : String(trackingData.estimatedDelivery);
    embed.addFields({
      name: "📅 Livraison estimée",
      value: val,
      inline: true,
    });
  }

  if (trackingData.pickupPoint) {
    embed.addFields({
      name: "📍 Point de retrait",
      value: truncate(trackingData.pickupPoint, 250),
      inline: false,
    });
  }

  if (pkg?.pickup_code) {
    embed.addFields({
      name: "🔑 Code de retrait / Chrono Pass",
      value: `\`${pkg.pickup_code}\``,
      inline: true,
    });
  }

  // Encart dédié le jour J (en cours de livraison)
  if (isOutForDelivery) {
    const deliveryLines = [];
    if (trackingData.meta?.deliverySlot) {
      deliveryLines.push(`🕒 **Créneau annoncé :** ${trackingData.meta.deliverySlot}`);
    }
    if (trackingData.meta?.deliveryType) {
      deliveryLines.push(`🔐 **Mode :** ${trackingData.meta.deliveryType}`);
    }
    if (liveMapUrl) {
      deliveryLines.push(
        "📍 **Carte du camion en direct** disponible sur Chronopost *(code postal requis)* via le bouton **Localiser le camion** ci-dessous."
      );
    }
    if (deliveryLines.length > 0) {
      embed.addFields({
        name: "🚚 Livraison en cours aujourd'hui",
        value: truncate(deliveryLines.join("\n"), 1020),
        inline: false,
      });
    }
  }

  // Métadonnées utiles (ex: colis groupé Chronopost, instructions, pays d'origine Cainiao)
  const metaParts = [];
  if (trackingData.meta?.parcelRank) metaParts.push(`Colis **${trackingData.meta.parcelRank}**`);
  if (trackingData.meta?.companionParcel) metaParts.push(`Colis associé : \`${trackingData.meta.companionParcel}\``);
  if (trackingData.meta?.deliveryType && !isOutForDelivery) {
    metaParts.push(`Mode : ${trackingData.meta.deliveryType}`);
  }
  if (trackingData.meta?.deliverySlot && !isOutForDelivery) {
    metaParts.push(`Créneau : ${trackingData.meta.deliverySlot}`);
  }
  if (trackingData.meta?.deliveryInstruction) {
    metaParts.push(`Instruction : ${trackingData.meta.deliveryInstruction}`);
  }
  if (trackingData.meta?.coldChain) {
    metaParts.push(`Transport : ${trackingData.meta.coldChain}`);
  }
  if (trackingData.meta?.originCountry && trackingData.meta?.destCountry) {
    metaParts.push(`Trajet : ${trackingData.meta.originCountry} → ${trackingData.meta.destCountry}`);
  }
  if (metaParts.length > 0) {
    embed.addFields({
      name: "ℹ️ Infos complémentaires",
      value: metaParts.join(" · "),
      inline: false,
    });
  }

  // Dernières étapes (si on n'est pas déjà redondant ou pour consultation rapide)
  const recentEvents = (trackingData.events || []).slice(0, 4);
  if (recentEvents.length > 0 && mode !== "update") {
    const text = recentEvents.map((e, i) => formatEventBullet(e, i === 0)).join("\n");
    embed.addFields({
      name: `📋 Dernières étapes (${trackingData.events.length} au total)`,
      value: truncate(text, 1020),
      inline: false,
    });
  } else if (trackingData.pending) {
    embed.addFields({
      name: "⏳ En attente du transporteur",
      value:
        "Le numéro est bien enregistré ! Dès que le transporteur scanne le colis, je t'envoie immédiatement un MP.",
      inline: false,
    });
  }

  if (cardBuffer) {
    embed.setImage(`attachment://${imgName}`);
  }

  embed.setFooter({
    text: `${carrierMeta.name} · ${trackingData.events?.length || 0} étape(s) · Source: ${trackingData.provider}`,
  });

  // Boutons interactifs (2 rangées aérées)
  const components = [];
  if (pkg?.id) {
    const isArchived = pkg.status === "delivered" || pkg.status === "archived";
    const row1 = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`pkg_refresh:${pkg.id}`)
        .setLabel("Actualiser")
        .setEmoji("🔄")
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`pkg_history:${pkg.id}`)
        .setLabel("Historique")
        .setEmoji("📜")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`pkg_rename:${pkg.id}`)
        .setLabel("Renommer")
        .setEmoji("✏️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`pkg_carrier:${pkg.id}`)
        .setLabel("Transporteur")
        .setEmoji("🚚")
        .setStyle(ButtonStyle.Secondary)
    );

    const mapsUrl = trackingData.pickupPoint
      ? buildGoogleMapsDirectionsUrl(trackingData.pickupPoint)
      : null;

    const row2Buttons = [
      new ButtonBuilder()
        .setLabel(liveMapUrl ? "Localiser le camion" : "Suivi en ligne")
        .setEmoji(liveMapUrl ? "📍" : "🔗")
        .setStyle(ButtonStyle.Link)
        .setURL(liveMapUrl || trackingUrl),
    ];

    if (mapsUrl) {
      row2Buttons.push(
        new ButtonBuilder()
          .setLabel("Itinéraire")
          .setEmoji("🧭")
          .setStyle(ButtonStyle.Link)
          .setURL(mapsUrl)
      );
    }

    if (!isArchived) {
      row2Buttons.push(
        new ButtonBuilder()
          .setCustomId(`pkg_code:${pkg.id}`)
          .setLabel(pkg.pickup_code ? `Code : ${truncate(pkg.pickup_code, 14)}` : "Code retrait")
          .setEmoji("🔑")
          .setStyle(ButtonStyle.Secondary)
      );
    }

    if (trackingData.carrier === "colisprive" && row2Buttons.length < 4) {
      row2Buttons.push(
        new ButtonBuilder()
          .setCustomId(`pkg_postal:${pkg.id}`)
          .setLabel(pkg.postal_code ? `CP : ${pkg.postal_code}` : "Code postal")
          .setEmoji("📮")
          .setStyle(ButtonStyle.Secondary)
      );
    }

    row2Buttons.push(
      new ButtonBuilder()
        .setCustomId(`pkg_delete:${pkg.id}`)
        .setLabel(isArchived ? "Supprimer" : "Arrêter")
        .setEmoji("🗑️")
        .setStyle(ButtonStyle.Danger)
    );

    components.push(row1, new ActionRowBuilder().addComponents(...row2Buttons));

    // Rangée 3 contextuelle : bouton "Colis récupéré" (point relais) + bouton "Colis associé" (Chronopost / Cainiao)
    const row3Buttons = [];
    if (!isArchived && trackingData.category === "pickup_ready" && !trackingData.isFinal) {
      row3Buttons.push(
        new ButtonBuilder()
          .setCustomId(`pkg_collected:${pkg.id}`)
          .setLabel("Colis récupéré")
          .setEmoji("✅")
          .setStyle(ButtonStyle.Success)
      );
    }

    const rawCompanion = trackingData.meta?.companionParcel || trackingData.meta?.realMailNo || null;
    const companionId = rawCompanion ? String(rawCompanion).trim().toUpperCase() : null;
    if (
      companionId &&
      companionId !== String(trackingData.trackingId).toUpperCase() &&
      /^[A-Z0-9]{8,34}$/.test(companionId)
    ) {
      row3Buttons.push(
        new ButtonBuilder()
          .setCustomId(`pkg_add_companion:${companionId}`.slice(0, 100))
          .setLabel(`Suivre ${truncate(companionId, 20)}`)
          .setEmoji("➕")
          .setStyle(ButtonStyle.Secondary)
      );
    }

    if (trackingData.carrier === "colisprive" && row2Buttons.length >= 5 && !row2Buttons.some((b) => b.data.custom_id?.startsWith("pkg_postal:"))) {
      row3Buttons.push(
        new ButtonBuilder()
          .setCustomId(`pkg_postal:${pkg.id}`)
          .setLabel(pkg.postal_code ? `CP : ${pkg.postal_code}` : "Code postal")
          .setEmoji("📮")
          .setStyle(ButtonStyle.Secondary)
      );
    }

    if (row3Buttons.length > 0) {
      components.push(new ActionRowBuilder().addComponents(...row3Buttons.slice(0, 5)));
    }
  } else {
    const mapsUrl = trackingData.pickupPoint
      ? buildGoogleMapsDirectionsUrl(trackingData.pickupPoint)
      : null;
    const btns = [
      new ButtonBuilder()
        .setLabel(liveMapUrl ? "Localiser le camion" : "Suivi en ligne")
        .setEmoji(liveMapUrl ? "📍" : "🔗")
        .setStyle(ButtonStyle.Link)
        .setURL(liveMapUrl || trackingUrl),
    ];
    if (mapsUrl) {
      btns.push(
        new ButtonBuilder()
          .setLabel("Itinéraire")
          .setEmoji("🧭")
          .setStyle(ButtonStyle.Link)
          .setURL(mapsUrl)
      );
    }
    components.push(new ActionRowBuilder().addComponents(...btns));
  }

  // En-tête texte (très utile pour l'aperçu notification mobile)
  let content = undefined;
  if (mode === "update" && changes?.pushHeadline) {
    content = changes.pushHeadline;
  } else if (mode === "added") {
    if (trackingData.isFinal) {
      content = `✅ **${carrierMeta.name}** détecté pour \`${trackingData.trackingId}\` — ce colis est **déjà livré** (ajouté dans tes archives).`;
    } else {
      content = `✅ **${carrierMeta.name}** détecté et enregistré ! Je te tiens au courant en MP à **chaque modification**.`;
    }
  } else if (mode === "already_tracked") {
    content = `ℹ️ Tu suis déjà \`${trackingData.trackingId}\` (**#${pkg.id}**) — voici son état actualisé :`;
  }

  return { content, embeds: [embed], files, components };
}

/**
 * Construit le message lorsqu'un numéro n'a pas encore été trouvé dans les APIs gratuites.
 */
export function buildNotFoundMessage(detection, requestedName = null) {
  const carrierMeta = getCarrierMeta(detection.guessedCarrier, detection.guessedCarrierLabel);

  const lines = [];
  if (detection.guessedCarrier !== "unknown") {
    lines.push(
      `🔎 Format reconnu : **${carrierMeta.emoji} ${carrierMeta.name}**${detection.guessedReason ? ` *(${detection.guessedReason})*` : ""}`
    );
  } else {
    lines.push("🔎 Aucun transporteur gratuit (La Poste, Colissimo, Chronopost, GLS, Cainiao, bpost, PostNL) n'a encore de données pour ce numéro.");
  }

  lines.push("");

  if (detection.guessedNeedsPostalCode) {
    lines.push(
      "📮 **Colis Privé demande ton code postal** pour afficher le suivi."
    );
    lines.push(
      "👉 Envoie `cp 75001` (ton code postal) une seule fois en MP pour l'enregistrer par défaut, ou renvoie `<numéro> 75001`, ou clique sur **« Suivre en attente »** puis **📮 Code postal**."
    );
  } else if (detection.guessedLiveSupported || detection.guessedCarrier === "unknown") {
    lines.push(
      "💡 **Pourquoi ?** Le colis vient peut-être tout juste d'être expédié et n'a pas encore été scanné par le transporteur."
    );
    lines.push(
      "Clique sur **« Suivre en attente »** ci-dessous pour que je le surveille automatiquement et te prévienne dès la 1ère étape ! (Tu pourras aussi choisir manuellement le transporteur via le bouton **🚚 Transporteur**.)"
    );
  } else {
    lines.push(
      `⚠️ **${carrierMeta.name}** protège son suivi public (anti-bot / clé API requise).`
    );
    lines.push(
      "👉 Tu peux suivre le colis via **Suivi en ligne**, ou cliquer sur **Suivre en attente** puis **🚚 Transporteur** si ce n'est pas le bon transporteur (ex : Colis Privé)."
    );
  }

  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setTitle(`❓ Suivi introuvable pour \`${detection.trackingId}\``)
    .setDescription(lines.join("\n"))
    .setTimestamp();

  // Encoder un bouton "Suivre quand même en attente" (customId <= 100 chars)
  const safeName = requestedName ? requestedName.slice(0, 35) : "";
  const pendingCustomId = `pkg_watch_pending:${detection.trackingId}:${detection.guessedCarrier}:${safeName}`.slice(0, 100);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(pendingCustomId)
      .setLabel("Suivre en attente")
      .setEmoji("⏳")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setLabel(`Ouvrir sur ${carrierMeta.name}`)
      .setEmoji("🔗")
      .setStyle(ButtonStyle.Link)
      .setURL(detection.trackingUrl)
  );

  return { embeds: [embed], components: [row] };
}

/**
 * Construit la liste interactive des colis suivis (ou archivés).
 */
export function buildPackageListMessage(packages, { archived = false } = {}) {
  if (!packages || packages.length === 0) {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(archived ? "🗄️ Archives vides" : "📭 Aucun colis en cours de suivi")
      .setDescription(
        archived
          ? "Tu n'as aucun colis livré ou archivé pour l'instant."
          : "Envoie-moi simplement un **numéro de suivi** ici en MP (ex: `AB123456789FR` ou `6A12345678901 Clavier`) et je m'occupe de tout !"
      );
    return { embeds: [embed], components: [] };
  }

  const embed = new EmbedBuilder()
    .setColor(archived ? 0x64748b : 0x5865f2)
    .setTitle(archived ? `🗄️ Colis archivés / livrés (${packages.length})` : `📦 Tes colis en cours (${packages.length})`)
    .setDescription(
      archived
        ? "Sélectionne un colis dans le menu ci-dessous pour revoir son historique complet."
        : `Vérification auto toutes les **${config.checkIntervalMinutes} min** (**${config.deliveryCheckIntervalMinutes} min** le jour de livraison). Sélectionne un colis ci-dessous pour voir sa carte détaillée.`
    )
    .setTimestamp();

  for (const pkg of packages.slice(0, 15)) {
    const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
    const catMeta = CATEGORY_META[pkg.last_category] || CATEGORY_META.in_transit;
    const bar = buildProgressBar(pkg.last_step_id || 1, pkg.last_step_total || 5, pkg.last_category === "exception");
    const title = pkg.name
      ? `#${pkg.id} · ${carrierMeta.emoji} ${pkg.name}`
      : `#${pkg.id} · ${carrierMeta.emoji} ${carrierMeta.name} (${pkg.tracking_id})`;

    const lines = [
      `\`${pkg.tracking_id}\` · **${carrierMeta.name}**`,
      `${catMeta.emoji} ${truncate(pkg.last_status || "En attente", 90)}`,
      `${bar}${pkg.last_check ? ` · Maj ${formatDiscordTimestamp(`${pkg.last_check}Z`, "R")}` : ""}`,
    ];
    if (pkg.last_pickup_point) {
      lines.push(`📍 ${truncate(pkg.last_pickup_point, 75)}`);
    }

    embed.addFields({
      name: truncate(title, 250),
      value: lines.join("\n"),
      inline: false,
    });
  }

  const components = [];

  // Menu déroulant pour ouvrir un colis directement
  const options = packages.slice(0, 25).map((pkg) => {
    const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
    return {
      label: truncate(`#${pkg.id} — ${pkg.name || pkg.tracking_id}`, 95),
      description: truncate(`${carrierMeta.name} · ${pkg.last_status || "En attente"}`, 95),
      value: String(pkg.id),
      emoji: carrierMeta.emoji,
    };
  });

  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("pkg_select_view")
          .setPlaceholder("🔍 Voir le détail d'un colis…")
          .addOptions(options)
      )
    );
  }

  if (!archived) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("pkg_refresh_all")
          .setLabel("Tout actualiser maintenant")
          .setEmoji("🔄")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("pkg_view_archives")
          .setLabel("Voir les archives")
          .setEmoji("🗄️")
          .setStyle(ButtonStyle.Secondary)
      )
    );
  }

  return { embeds: [embed], components };
}

/**
 * Construit un ou plusieurs embeds contenant l'intégralité de l'historique détaillé d'un colis.
 */
export function buildFullHistoryMessage(pkg, events) {
  const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
  const title = pkg.name
    ? `📜 Historique complet — ${pkg.name} (${pkg.tracking_id})`
    : `📜 Historique complet — ${pkg.tracking_id}`;

  if (!events || events.length === 0) {
    const embed = new EmbedBuilder()
      .setColor(carrierMeta.colorInt)
      .setTitle(title)
      .setDescription("Aucune étape enregistrée pour le moment. Je te préviendrai dès la première activité !");
    return { embeds: [embed] };
  }

  const lines = events.map((evt, idx) => {
    const dateStr = evt.event_date ? formatShortDateTimeFr(evt.event_date) : "Date inconnue";
    const loc = evt.location ? ` — *${evt.location}*` : "";
    const code = evt.code ? ` \`[${evt.code}]\`` : "";
    let detailStr = "";
    if (evt.details) {
      try {
        const parsed = JSON.parse(evt.details);
        if (Array.isArray(parsed) && parsed.length > 0) {
          detailStr = `\n　↳ *${parsed.join(" · ")}*`;
        }
      } catch {
        detailStr = `\n　↳ *${evt.details}*`;
      }
    }
    const bullet = idx === 0 ? "🟢" : "⚪";
    return `${bullet} **${dateStr}**${code} : ${evt.label}${loc}${detailStr}`;
  });

  // Découper proprement sous la limite Discord de 4000 caractères par embed
  const chunks = [];
  let current = "";
  for (const line of lines) {
    if ((current + "\n" + line).length > 3800) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);

  const embeds = chunks.slice(0, 3).map((chunk, i) =>
    new EmbedBuilder()
      .setColor(carrierMeta.colorInt)
      .setTitle(i === 0 ? truncate(title, 250) : `${truncate(title, 220)} (suite ${i + 1})`)
      .setDescription(chunk)
      .setFooter({ text: `${carrierMeta.name} · ${events.length} étape(s) au total` })
  );

  return { embeds };
}

export const SELECTABLE_CARRIERS = [
  { id: "chronopost", label: "Chronopost", description: "Suivi live détaillé (agences & points relais)", emoji: "⚡" },
  { id: "colissimo", label: "Colissimo", description: "Suivi live La Poste / Colissimo", emoji: "📦" },
  { id: "laposte", label: "La Poste", description: "Lettre suivie, Courrier, International", emoji: "📮" },
  { id: "colisprive", label: "Colis Privé", description: "Suivi live gratuit (code postal requis)", emoji: "📬" },
  { id: "gls", label: "GLS", description: "Suivi live GLS France / Europe", emoji: "🚚" },
  { id: "cainiao", label: "Cainiao / AliExpress / Temu", description: "Suivi live Chine & International", emoji: "🌏" },
  { id: "bpost", label: "bpost", description: "Suivi live Belgique", emoji: "🇧🇪" },
  { id: "postnl", label: "PostNL", description: "Suivi live Pays-Bas / Europe", emoji: "🇳🇱" },
  { id: "mondialrelay", label: "Mondial Relay", description: "Lien direct (+ live si clé 17TRACK)", emoji: "🏪" },
  { id: "dpd", label: "DPD", description: "Lien direct (+ live si clé 17TRACK)", emoji: "🔴" },
  { id: "dhl", label: "DHL", description: "Lien direct (+ live si clé DHL/17TRACK)", emoji: "✈️" },
  { id: "ups", label: "UPS", description: "Lien direct (+ live si clé 17TRACK)", emoji: "🟤" },
  { id: "fedex", label: "FedEx", description: "Lien direct (+ live si clé 17TRACK)", emoji: "🟣" },
  { id: "relaiscolis", label: "Relais Colis", description: "Lien direct (+ live si clé 17TRACK)", emoji: "🛍️" },
  { id: "vintedgo", label: "Vinted Go", description: "Lien direct (+ live si clé 17TRACK)", emoji: "👕" },
  { id: "amazon", label: "Amazon Logistics", description: "Lien direct vers commandes Amazon", emoji: "📦" },
];

export function buildCarrierPickerMessage(pkg) {
  const currentMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
  const options = SELECTABLE_CARRIERS.map((c) => ({
    label: c.label,
    description: c.description,
    value: c.id,
    emoji: c.emoji,
    default: c.id === pkg.carrier,
  }));

  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`pkg_carrier_select:${pkg.id}`)
      .setPlaceholder("Choisis le bon transporteur…")
      .addOptions(options)
  );

  return {
    content: `🚚 **Modifier le transporteur** de **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`)\nActuellement : ${currentMeta.emoji} **${currentMeta.name}**`,
    components: [row],
  };
}

export function buildPostalCodeModal(pkg, targetCarrier = "") {
  const modal = new ModalBuilder()
    .setCustomId(`pkg_postal_modal:${pkg.id}:${targetCarrier}`)
    .setTitle(`Code postal — Colis #${pkg.id}`);

  const input = new TextInputBuilder()
    .setCustomId("postal_code_input")
    .setLabel("Code postal de livraison (requis Colis Privé)")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(4)
    .setMaxLength(10)
    .setPlaceholder("Ex : 75001");

  if (pkg.postal_code) {
    input.setValue(pkg.postal_code);
  }

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

export function buildRenameModal(pkg) {
  const modal = new ModalBuilder()
    .setCustomId(`pkg_rename_modal:${pkg.id}`)
    .setTitle(`Renommer le colis #${pkg.id}`);

  const input = new TextInputBuilder()
    .setCustomId("package_name_input")
    .setLabel("Nom du colis (laisser vide pour effacer)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(80)
    .setPlaceholder("Ex : Écran PC, Chaussures, Commande…");

  if (pkg.name) {
    input.setValue(pkg.name);
  }

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

export function buildPickupCodeModal(pkg) {
  const modal = new ModalBuilder()
    .setCustomId(`pkg_code_modal:${pkg.id}`)
    .setTitle(`Code retrait — Colis #${pkg.id}`);

  const input = new TextInputBuilder()
    .setCustomId("pickup_code_input")
    .setLabel("Code retrait / Chrono Pass (vide = effacer)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(60)
    .setPlaceholder("Ex : 4829 ou A1B2C3");

  if (pkg.pickup_code) {
    input.setValue(pkg.pickup_code);
  }

  modal.addComponents(new ActionRowBuilder().addComponents(input));
  return modal;
}

/**
 * Construit le briefing matinal quotidien synthétique (8h par défaut).
 */
export function buildMorningBriefMessage(packages) {
  const outForDelivery = packages.filter((p) => p.last_category === "out_for_delivery");
  const pickupReady = packages.filter((p) => p.last_category === "pickup_ready");
  const exceptions = packages.filter((p) => p.last_category === "exception");
  const others = packages.filter(
    (p) => !["out_for_delivery", "pickup_ready", "exception"].includes(p.last_category)
  );

  const fmtLine = (p) => {
    const meta = getCarrierMeta(p.carrier, p.carrier_label);
    const title = p.name ? `**${p.name}** (\`${p.tracking_id}\`)` : `\`${p.tracking_id}\``;
    const codePart = p.pickup_code ? ` · 🔑 \`${p.pickup_code}\`` : "";
    return `${meta.emoji} **#${p.id}** ${title}${codePart}\n　↳ *${truncate(p.last_status || "En attente", 95)}*`;
  };

  const embed = new EmbedBuilder()
    .setColor(outForDelivery.length > 0 ? 0x38bdf8 : pickupReady.length > 0 ? 0xa855f7 : 0x5865f2)
    .setTitle(`☀️ Briefing colis du matin — ${packages.length} suivi(s) actif(s)`)
    .setTimestamp();

  if (outForDelivery.length > 0) {
    embed.addFields({
      name: `🚚 En livraison aujourd'hui (${outForDelivery.length})`,
      value: truncate(outForDelivery.map(fmtLine).join("\n"), 1020),
      inline: false,
    });
  }
  if (pickupReady.length > 0) {
    embed.addFields({
      name: `🏪 À récupérer en point relais (${pickupReady.length})`,
      value: truncate(
        pickupReady
          .map((p) => {
            const loc = p.last_pickup_point ? `\n　📍 *${truncate(p.last_pickup_point, 80)}*` : "";
            return `${fmtLine(p)}${loc}`;
          })
          .join("\n"),
        1020
      ),
      inline: false,
    });
  }
  if (exceptions.length > 0) {
    embed.addFields({
      name: `⚠️ Alertes / Incidents (${exceptions.length})`,
      value: truncate(exceptions.map(fmtLine).join("\n"), 1020),
      inline: false,
    });
  }
  if (others.length > 0) {
    embed.addFields({
      name: `📦 En acheminement / attente (${others.length})`,
      value: truncate(others.slice(0, 8).map(fmtLine).join("\n"), 1020),
      inline: false,
    });
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("pkg_refresh_all")
      .setLabel("Tout actualiser maintenant")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Primary)
  );

  return {
    content: `☀️ **Bonjour !** Voici le point sur tes **${packages.length}** colis en cours :`,
    embeds: [embed],
    components: [row],
  };
}

/**
 * Construit un rappel de retrait en point relais / consigne (J+3, J+6...).
 */
export function buildPickupReminderMessage(pkg, daysWaiting) {
  const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
  const trackingUrl = buildCarrierTrackingUrl(pkg.carrier, pkg.tracking_id, pkg.tracking_url);
  const mapsUrl = pkg.last_pickup_point ? buildGoogleMapsDirectionsUrl(pkg.last_pickup_point) : null;

  const lines = [
    `Ton colis **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`) t'attend depuis **${daysWaiting} jours** !`,
    "Pense à le récupérer avant la fin du délai de garde (généralement 7 à 14 jours selon le relais).",
  ];
  if (pkg.last_pickup_point) {
    lines.push(`\n📍 **Lieu :** ${pkg.last_pickup_point}`);
  }
  if (pkg.pickup_code) {
    lines.push(`🔑 **Code de retrait :** \`${pkg.pickup_code}\``);
  }

  const embed = new EmbedBuilder()
    .setColor(0xa855f7)
    .setAuthor({ name: `${carrierMeta.emoji} ${carrierMeta.name}` })
    .setTitle(`⏰ Rappel retrait (J+${daysWaiting}) — ${pkg.name || pkg.tracking_id}`)
    .setURL(trackingUrl)
    .setDescription(lines.join("\n"))
    .setTimestamp();

  const buttons = [
    new ButtonBuilder()
      .setCustomId(`pkg_collected:${pkg.id}`)
      .setLabel("Colis récupéré")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),
  ];
  if (mapsUrl) {
    buttons.push(
      new ButtonBuilder()
        .setLabel("Itinéraire")
        .setEmoji("🧭")
        .setStyle(ButtonStyle.Link)
        .setURL(mapsUrl)
    );
  }
  buttons.push(
    new ButtonBuilder()
      .setLabel("Suivi en ligne")
      .setEmoji("🔗")
      .setStyle(ButtonStyle.Link)
      .setURL(trackingUrl)
  );

  return {
    content: `⏰ **Rappel point relais (J+${daysWaiting})** : **${pkg.name || pkg.tracking_id}** t'attend !`,
    embeds: [embed],
    components: [new ActionRowBuilder().addComponents(...buttons)],
  };
}

/**
 * Construit une alerte lorsque le colis n'a eu aucun mouvement depuis plusieurs jours.
 */
export function buildStalePackageMessage(pkg, daysWithoutMove) {
  const carrierMeta = getCarrierMeta(pkg.carrier, pkg.carrier_label);
  const trackingUrl = buildCarrierTrackingUrl(pkg.carrier, pkg.tracking_id, pkg.tracking_url);

  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setAuthor({ name: `${carrierMeta.emoji} ${carrierMeta.name}` })
    .setTitle(`⏳ Aucun mouvement depuis ${daysWithoutMove} jours — ${pkg.name || pkg.tracking_id}`)
    .setURL(trackingUrl)
    .setDescription(
      [
        `Le colis \`${pkg.tracking_id}\` (**#${pkg.id}**) n'a enregistré aucune nouvelle étape depuis **${daysWithoutMove} jours**.`,
        `Dernier statut : *${pkg.last_status || "Inconnu"}*`,
        "",
        "💡 Il peut être utile de vérifier le suivi officiel ou de contacter le vendeur / transporteur.",
      ].join("\n")
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`pkg_refresh:${pkg.id}`)
      .setLabel("Vérifier maintenant")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setLabel("Suivi en ligne")
      .setEmoji("🔗")
      .setStyle(ButtonStyle.Link)
      .setURL(trackingUrl),
    new ButtonBuilder()
      .setCustomId(`pkg_delete:${pkg.id}`)
      .setLabel("Arrêter le suivi")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger)
  );

  return {
    content: `⏳ **Colis sans mouvement (${daysWithoutMove}j)** : **${pkg.name || pkg.tracking_id}**`,
    embeds: [embed],
    components: [row],
  };
}

export function buildHelpEmbed() {
  const extraApis = [];
  if (config.apis.dhlApiKey) extraApis.push("DHL");
  if (config.apis.track17ApiKey) extraApis.push("17TRACK (+2500 transporteurs)");

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle("📦 Package Tracker — Mode d'emploi")
    .setDescription(
      "**Envoie simplement ton numéro de suivi ici en MP**, je détecte automatiquement le transporteur, je l'enregistre et je te préviens à **chaque changement** !"
    )
    .addFields(
      {
        name: "✨ Exemples en MP direct",
        value: [
          "• `AB123456789FR` → détecte et suit automatiquement",
          "• `6A12345678901 Clavier mécanique` → détecte + nomme le colis",
          "• `Q12345678901 75001 Chaussures` → suivi Colis Privé avec code postal",
          "• Colle un **lien de suivi** → j'extrais le numéro tout seul",
          "• Colle **plusieurs numéros** (1 par ligne) → tous ajoutés d'un coup",
        ].join("\n"),
      },
      {
        name: "💬 Raccourcis rapides en MP",
        value: [
          "• `liste` — Voir tous tes colis actifs",
          "• `refresh` — Vérifier tous tes colis tout de suite",
          "• `archives` — Voir tes colis livrés / archivés",
          "• `code #1 4829` — Enregistrer un code retrait / Chrono Pass",
          "• `cp 75001` — Enregistrer ton code postal par défaut (pour Colis Privé)",
          "• `transporteur #3 chronopost` — Corriger le transporteur d'un colis",
          "• `renommer #1 Mon colis` · `stop #1` — Renommer ou arrêter",
          "• `stats` · `sante` · `emails` · `tester` · `export` — Stats, santé, IMAP, tests & CSV",
          "• `/suivi ...` — Commandes slash disponibles partout",
        ].join("\n"),
      },
      {
        name: "🚚 Transporteurs suivis en direct",
        value: [
          "**Gratuits sans clé :** Chronopost *(agences + points relais)*, Colissimo, La Poste *(Lettre suivie, Courrier, International)*, **Colis Privé** *(avec code postal)*, GLS, Cainiao *(AliExpress, Temu, Shein, Yanwen, China Post)*, bpost, PostNL.",
          extraApis.length > 0
            ? `**APIs activées :** ${extraApis.join(", ")}`
            : "**Détection de format + lien direct :** Mondial Relay, DPD, UPS, FedEx, DHL, Relais Colis, Vinted Go, Amazon *(suivi auto activable via clé gratuite 17TRACK ou DHL)*.",
        ].join("\n"),
      }
    )
    .setFooter({
      text: `Vérification auto toutes les ${config.checkIntervalMinutes} min (${config.deliveryCheckIntervalMinutes} min le jour de livraison)`,
    });
}
