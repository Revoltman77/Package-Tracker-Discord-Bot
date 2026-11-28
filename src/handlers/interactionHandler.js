import { MessageFlags } from "discord.js";
import { getCarrierMeta, isUserAllowed } from "../config.js";
import {
  getActivePackagesByUser,
  getArchivedPackagesByUser,
  getEvents,
  getPackageById,
  getUserDefaultPostalCode,
  renamePackage,
  savePackageLiveMessage,
  setPackagePickupCode,
} from "../database.js";
import {
  buildCarrierPickerMessage,
  buildFullHistoryMessage,
  buildPackageListMessage,
  buildPackageMessage,
  buildPickupCodeModal,
  buildPostalCodeModal,
  buildRenameModal,
} from "../services/messageBuilder.js";
import {
  buildCardSafe,
  buildTrackingDataFromDb,
  changePackageCarrier,
  collectTrackingPackage,
  refreshPackage,
  registerPackageForUser,
  registerPendingPackage,
  stopTrackingPackage,
} from "../services/packageService.js";
import {
  checkSinglePackageAndNotify,
  updateBotPresence,
} from "../services/scheduler.js";
import { execute as executeSuiviCommand } from "../commands/suivi.js";
import { logger } from "../utils/logger.js";

function verifyOwnership(pkg, userId) {
  return Boolean(pkg && String(pkg.user_id) === String(userId));
}

export async function handleInteraction(interaction) {
  if (!isUserAllowed(interaction.user.id)) {
    const payload = { content: "⛔ Ce bot est privé.", flags: MessageFlags.Ephemeral };
    if (interaction.isRepliable()) {
      await interaction.reply(payload).catch(() => {});
    }
    return;
  }

  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "suivi") {
        await executeSuiviCommand(interaction);
      }
      return;
    }

    if (interaction.isButton()) {
      await handleButton(interaction);
      return;
    }

    if (interaction.isStringSelectMenu()) {
      await handleSelectMenu(interaction);
      return;
    }

    if (interaction.isModalSubmit()) {
      await handleModalSubmit(interaction);
    }
  } catch (err) {
    logger.error("INTERACTION", `Erreur interaction (${interaction.customId || interaction.commandName})`, err);
    const payload = {
      content: `❌ Une erreur est survenue : ${err.message}`,
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else if (interaction.isRepliable()) {
      await interaction.reply(payload).catch(() => {});
    }
  }
}

async function handleButton(interaction) {
  const customId = interaction.customId;

  // 1. Actualiser un colis
  if (customId.startsWith("pkg_refresh:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await refreshPackage(pkg);
    const cardBuffer = await buildCardSafe(result.trackingData, result.pkg.name, {
      pickupCode: result.pkg.pickup_code,
    });

    const updatedPayload = buildPackageMessage(result.pkg, result.trackingData, {
      mode: result.changes.hasChanges ? "update" : "view",
      changes: result.changes,
      cardBuffer,
    });

    await interaction.message
      .edit({
        content: updatedPayload.content ?? null,
        embeds: updatedPayload.embeds,
        files: updatedPayload.files,
        components: updatedPayload.components,
      })
      .then(() => {
        if (interaction.message?.id && interaction.message?.channelId) {
          savePackageLiveMessage(result.pkg.id, interaction.message.channelId, interaction.message.id);
        }
      })
      .catch(async () => {
        const sent = await interaction.followUp(updatedPayload).catch(() => null);
        if (sent?.id && sent?.channelId) {
          savePackageLiveMessage(result.pkg.id, sent.channelId, sent.id);
        }
      });

    if (result.changes.justDelivered) {
      updateBotPresence(interaction.client);
    }

    const replyText = result.changes.hasChanges
      ? `✅ Actualisé ! ${result.changes.summaryLines.join(" · ")}`
      : "✅ Actualisé — aucune nouvelle modification pour le moment.";

    await interaction.editReply({ content: replyText });
    return;
  }

  // 2. Voir tout l'historique détaillé
  if (customId.startsWith("pkg_history:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    const events = getEvents(pkg.id);
    const payload = buildFullHistoryMessage(pkg, events);
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    return;
  }

  // 3. Ouvrir le modal de renommage
  if (customId.startsWith("pkg_rename:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.showModal(buildRenameModal(pkg));
    return;
  }

  // 4. Modifier le transporteur (affiche un menu déroulant des transporteurs)
  if (customId.startsWith("pkg_carrier:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.reply({
      ...buildCarrierPickerMessage(pkg),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 5. Modifier le code postal (Colis Privé)
  if (customId.startsWith("pkg_postal:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.showModal(buildPostalCodeModal(pkg, pkg.carrier));
    return;
  }

  // 5b. Modifier le code de retrait / Chrono Pass
  if (customId.startsWith("pkg_code:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.showModal(buildPickupCodeModal(pkg));
    return;
  }

  // 5c. Marquer un colis en point relais comme récupéré
  if (customId.startsWith("pkg_collected:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    collectTrackingPackage(pkg.id);
    updateBotPresence(interaction.client);
    await interaction.reply({
      content: `✅ **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`) marqué comme récupéré et archivé !`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 5d. Suivre un colis associé / relais en 1 clic (Chronopost groupé ou Cainiao -> La Poste)
  if (customId.startsWith("pkg_add_companion:")) {
    const companionId = customId.split(":")[1];
    if (!companionId) return;

    await interaction.deferReply();
    const res = await registerPackageForUser(interaction.user.id, companionId);
    if (res.outcome === "not_found") {
      await interaction.editReply(
        `⏳ Le colis associé \`${companionId}\` n'est pas encore scanné chez le transporteur. Réessaie un peu plus tard ou envoie-le en MP.`
      );
      return;
    }
    updateBotPresence(interaction.client);
    const payload = buildPackageMessage(res.pkg, res.trackingData, {
      mode: res.outcome === "already_tracked" ? "already_tracked" : "added",
      changes: res.changes || null,
      cardBuffer: res.cardBuffer,
    });
    const sent = await interaction.editReply(payload);
    if (sent?.id && sent?.channelId && res.pkg?.id) {
      savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
    }
    return;
  }

  // 6. Arrêter / supprimer le suivi
  if (customId.startsWith("pkg_delete:")) {
    const packageId = Number(customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    stopTrackingPackage(pkg.id);
    updateBotPresence(interaction.client);

    await interaction.reply({
      content: `🗑️ Suivi arrêté pour **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 7. Enregistrer un colis introuvable en mode "en attente"
  if (customId.startsWith("pkg_watch_pending:")) {
    const [, trackingId, guessedCarrier, ...nameParts] = customId.split(":");
    const name = nameParts.join(":") || null;

    await interaction.deferReply();
    const res = await registerPendingPackage(
      interaction.user.id,
      trackingId,
      guessedCarrier || "unknown",
      name
    );
    updateBotPresence(interaction.client);

    const payload = buildPackageMessage(res.pkg, res.trackingData, {
      mode: res.outcome === "already_tracked" ? "already_tracked" : "added",
      cardBuffer: res.cardBuffer,
    });

    const sent = await interaction.editReply(payload);
    if (sent?.id && sent?.channelId && res.pkg?.id) {
      savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
    }
    return;
  }

  // 8. Tout actualiser
  if (customId === "pkg_refresh_all") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const packages = getActivePackagesByUser(interaction.user.id);
    if (packages.length === 0) {
      await interaction.editReply({ content: "📭 Aucun colis actif à actualiser." });
      return;
    }

    await interaction.editReply({ content: `🔄 Vérification de **${packages.length}** colis…` });

    let updates = 0;
    let errors = 0;
    for (const pkg of packages) {
      const res = await checkSinglePackageAndNotify(interaction.client, pkg, { notify: true });
      if (res?.error) errors++;
      else if (res?.changes?.hasChanges) updates++;
      await new Promise((r) => setTimeout(r, 700));
    }

    await interaction.editReply({
      content:
        `✅ **${packages.length}** colis vérifié(s)` +
        (updates > 0 ? ` — **${updates}** mise(s) à jour envoyée(s) en MP !` : " — aucune nouveauté.") +
        (errors > 0 ? `\n⚠️ ${errors} erreur(s) temporaire(s).` : ""),
    });
    return;
  }

  // 9. Voir les archives
  if (customId === "pkg_view_archives") {
    const archived = getArchivedPackagesByUser(interaction.user.id, 15);
    await interaction.reply({
      ...buildPackageListMessage(archived, { archived: true }),
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleSelectMenu(interaction) {
  // 1. Ouvrir un colis depuis la liste
  if (interaction.customId === "pkg_select_view") {
    const packageId = Number(interaction.values?.[0]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();
    const trackingData = buildTrackingDataFromDb(pkg);
    const cardBuffer = await buildCardSafe(trackingData, pkg.name, {
      pickupCode: pkg.pickup_code,
    });
    const payload = buildPackageMessage(pkg, trackingData, { mode: "view", cardBuffer });

    const sent = await interaction.editReply(payload);
    if (sent?.id && sent?.channelId && pkg?.id) {
      savePackageLiveMessage(pkg.id, sent.channelId, sent.id);
    }
    return;
  }

  // 2. Changer le transporteur d'un colis
  if (interaction.customId.startsWith("pkg_carrier_select:")) {
    const packageId = Number(interaction.customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    const selectedCarrier = interaction.values?.[0];
    if (!selectedCarrier) return;

    // Si Colis Privé sélectionné et aucun code postal enregistré -> demander via Modal directement !
    const existingCp = pkg.postal_code || getUserDefaultPostalCode(interaction.user.id);
    if (selectedCarrier === "colisprive" && !existingCp) {
      await interaction.showModal(buildPostalCodeModal(pkg, "colisprive"));
      return;
    }

    await interaction.deferUpdate();
    const res = await changePackageCarrier(pkg, selectedCarrier);
    const meta = getCarrierMeta(res.pkg.carrier, res.pkg.carrier_label);

    await interaction.editReply({
      content: `✅ Transporteur de **${res.pkg.name || res.pkg.tracking_id}** (\`#${res.pkg.id}\`) changé en **${meta.emoji} ${meta.name}** !`,
      components: [],
    });

    // Envoyer la carte actualisée dans le fil MP
    const payload = buildPackageMessage(res.pkg, res.trackingData, {
      mode: "view",
      cardBuffer: res.cardBuffer,
    });
    if (interaction.channel) {
      const sent = await interaction.channel.send(payload).catch(() => null);
      if (sent?.id && sent?.channelId && res.pkg?.id) {
        savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
      }
    }
    updateBotPresence(interaction.client);
  }
}

async function handleModalSubmit(interaction) {
  // 1. Renommage d'un colis
  if (interaction.customId.startsWith("pkg_rename_modal:")) {
    const packageId = Number(interaction.customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    const newName = interaction.fields.getTextInputValue("package_name_input").trim();
    const updated = renamePackage(pkg.id, newName || null);

    await interaction.reply({
      content: updated.name
        ? `✏️ Colis \`#${updated.id}\` renommé en **${updated.name}**.`
        : `✏️ Nom retiré pour le colis \`#${updated.id}\` (\`${updated.tracking_id}\`).`,
      flags: MessageFlags.Ephemeral,
    });

    if (interaction.message?.editable) {
      const trackingData = buildTrackingDataFromDb(updated);
      const cardBuffer = await buildCardSafe(trackingData, updated.name, {
        pickupCode: updated.pickup_code,
      });
      const payload = buildPackageMessage(updated, trackingData, { mode: "view", cardBuffer });
      await interaction.message
        .edit({
          embeds: payload.embeds,
          files: payload.files,
          components: payload.components,
        })
        .catch(() => {});
    }
    return;
  }

  // 1b. Saisie du code de retrait / Chrono Pass
  if (interaction.customId.startsWith("pkg_code_modal:")) {
    const packageId = Number(interaction.customId.split(":")[1]);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    const rawCode = interaction.fields.getTextInputValue("pickup_code_input").trim();
    const updated = setPackagePickupCode(pkg.id, rawCode || null);

    await interaction.reply({
      content: updated.pickup_code
        ? `🔑 Code de retrait enregistré pour \`#${updated.id}\` : \`${updated.pickup_code}\`.`
        : `🔑 Code de retrait effacé pour \`#${updated.id}\`.`,
      flags: MessageFlags.Ephemeral,
    });

    if (interaction.message?.editable) {
      const trackingData = buildTrackingDataFromDb(updated);
      const cardBuffer = await buildCardSafe(trackingData, updated.name, {
        pickupCode: updated.pickup_code,
      });
      const payload = buildPackageMessage(updated, trackingData, { mode: "view", cardBuffer });
      await interaction.message
        .edit({
          embeds: payload.embeds,
          files: payload.files,
          components: payload.components,
        })
        .catch(() => {});
    }
    return;
  }

  // 2. Saisie du code postal (Colis Privé)
  if (interaction.customId.startsWith("pkg_postal_modal:")) {
    const [, rawId, targetCarrier] = interaction.customId.split(":");
    const packageId = Number(rawId);
    const pkg = getPackageById(packageId);
    if (!verifyOwnership(pkg, interaction.user.id)) {
      await interaction.reply({ content: "❌ Colis introuvable.", flags: MessageFlags.Ephemeral });
      return;
    }

    const cp = interaction.fields.getTextInputValue("postal_code_input").trim();
    if (!/^[A-Za-z0-9\-\s]{4,10}$/.test(cp)) {
      await interaction.reply({
        content: "❌ Code postal invalide (ex : `75001`).",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();
    const carrierToUse = targetCarrier || pkg.carrier || "colisprive";
    const res = await changePackageCarrier(pkg, carrierToUse, {
      postalCode: cp,
      saveAsDefaultPostal: false,
    });

    const meta = getCarrierMeta(res.pkg.carrier, res.pkg.carrier_label);
    const payload = buildPackageMessage(res.pkg, res.trackingData, {
      mode: "view",
      cardBuffer: res.cardBuffer,
    });
    payload.content = `✅ **${meta.emoji} ${meta.name}** configuré avec le code postal \`${cp}\` :`;

    const sent = await interaction.editReply(payload);
    if (sent?.id && sent?.channelId && res.pkg?.id) {
      savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
    }
    updateBotPresence(interaction.client);
  }
}
