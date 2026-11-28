import { getCarrierMeta, isUserAllowed } from "../config.js";
import {
  findUserPackageByQuery,
  getActivePackagesByUser,
  getArchivedPackagesByUser,
  getUserDefaultPostalCode,
  renamePackage,
  savePackageLiveMessage,
  setUserDefaultPostalCode,
} from "../database.js";
import { extractTrackingRequestsFromText } from "../trackers/detector.js";
import {
  buildCarrierPickerMessage,
  buildHelpEmbed,
  buildNotFoundMessage,
  buildPackageListMessage,
  buildPackageMessage,
} from "../services/messageBuilder.js";
import {
  changePackageCarrier,
  registerPackageForUser,
  resolveCarrierAlias,
  stopTrackingPackage,
} from "../services/packageService.js";
import {
  checkSinglePackageAndNotify,
  updateBotPresence,
} from "../services/scheduler.js";
import { logger } from "../utils/logger.js";

/**
 * Traite les messages privés (MP) envoyés au bot :
 * - Envoi direct d'un ou plusieurs numéros de suivi (avec nom optionnel ou URL)
 * - Raccourcis texte pratiques : liste, archives, refresh, renommer, stop, aide
 */
export async function handleDirectMessage(message) {
  if (message.author.bot) return;
  if (message.guild) return;

  const userId = message.author.id;
  if (!isUserAllowed(userId)) {
    logger.warn("DM", `Utilisateur non autorisé : ${userId} (${message.author.tag})`);
    await message.reply("⛔ Ce bot de suivi de colis est privé.").catch(() => {});
    return;
  }

  const raw = (message.content || "").trim();
  if (!raw) return;

  const lower = raw.toLowerCase();
  const [firstWord, ...restWords] = raw.split(/\s+/);
  const cmd = firstWord.toLowerCase();

  try {
    // 1. Aide
    if (["aide", "help", "?", "commandes"].includes(lower)) {
      await message.reply({ embeds: [buildHelpEmbed()] });
      return;
    }

    // 2. Liste des colis actifs
    if (["liste", "list", "colis", "mescolis", "suivis"].includes(lower)) {
      const packages = getActivePackagesByUser(userId);
      await message.reply(buildPackageListMessage(packages, { archived: false }));
      return;
    }

    // 3. Archives / colis livrés
    if (["archives", "archive", "historique", "livres", "livrés"].includes(lower)) {
      const archived = getArchivedPackagesByUser(userId, 15);
      await message.reply(buildPackageListMessage(archived, { archived: true }));
      return;
    }

    // 4. Actualiser tous les colis maintenant
    if (["refresh", "actualiser", "actu", "check", "maj", "verifier", "vérifier"].includes(lower)) {
      const packages = getActivePackagesByUser(userId);
      if (packages.length === 0) {
        await message.reply("📭 Aucun colis actif à actualiser.");
        return;
      }

      const statusMsg = await message.reply(`🔄 Vérification de **${packages.length}** colis en cours…`);
      let updatedCount = 0;
      let errorCount = 0;

      for (const pkg of packages) {
        const res = await checkSinglePackageAndNotify(message.client, pkg, { notify: true });
        if (res?.error) errorCount++;
        else if (res?.changes?.hasChanges) updatedCount++;
        await new Promise((r) => setTimeout(r, 800));
      }

      const summary =
        updatedCount > 0
          ? `✅ Vérification terminée (**${packages.length}** colis) — **${updatedCount}** mise(s) à jour envoyée(s) ci-dessus.`
          : `✅ Vérification terminée (**${packages.length}** colis) — aucune nouvelle modification pour le moment.`;
      const errNote = errorCount > 0 ? `\n⚠️ ${errorCount} colis temporairement inaccessible(s).` : "";

      await statusMsg.edit(`${summary}${errNote}`).catch(() => {});
      return;
    }

    // 5. Supprimer / arrêter le suivi d'un colis
    if (["stop", "supprimer", "suppr", "delete", "del", "retirer", "remove"].includes(cmd) && restWords.length > 0) {
      const query = restWords.join(" ");
      const pkg = findUserPackageByQuery(userId, query);
      if (!pkg) {
        await message.reply(`❌ Aucun colis trouvé pour \`${query}\`. Tape \`liste\` pour voir tes colis.`);
        return;
      }
      stopTrackingPackage(pkg.id);
      updateBotPresence(message.client);
      await message.reply(`🗑️ Suivi arrêté pour **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`).`);
      return;
    }

    // 6. Renommer un colis
    if (["renommer", "rename", "nom"].includes(cmd) && restWords.length >= 2) {
      const target = restWords[0];
      const newName = restWords.slice(1).join(" ").trim();
      const pkg = findUserPackageByQuery(userId, target);
      if (!pkg) {
        await message.reply(`❌ Aucun colis trouvé pour \`${target}\`. Exemple : \`renommer #1 Carte graphique\``);
        return;
      }
      const updated = renamePackage(pkg.id, newName);
      await message.reply(`✏️ Colis \`#${updated.id}\` (\`${updated.tracking_id}\`) renommé en **${updated.name}**.`);
      return;
    }

    // 7. Code postal par défaut (pour Colis Privé)
    if (["cp", "codepostal", "postal"].includes(cmd)) {
      if (restWords.length === 0) {
        const currentCp = getUserDefaultPostalCode(userId);
        await message.reply(
          currentCp
            ? `📮 Ton code postal par défaut actuel est \`${currentCp}\` (utilisé automatiquement pour Colis Privé).\nPour le changer : \`cp 75001\``
            : "📮 Aucun code postal par défaut enregistré.\nEnvoie par exemple `cp 75001` pour activer le suivi automatique **Colis Privé** !"
        );
        return;
      }
      const cp = restWords[0].trim();
      if (!/^[A-Za-z0-9\-]{4,10}$/.test(cp)) {
        await message.reply("❌ Code postal invalide. Exemple : `cp 75001`");
        return;
      }
      setUserDefaultPostalCode(userId, cp);
      await message.reply(
        `✅ Code postal par défaut enregistré : \`${cp}\`. Tes prochains colis **Colis Privé** seront détectés et suivis automatiquement !`
      );
      return;
    }

    // 8. Modifier le transporteur d'un colis (ex: "transporteur #3 chronopost" ou "transporteur #2 colisprive 75001")
    if (["transporteur", "carrier", "changer", "modifier", "fix"].includes(cmd) && restWords.length >= 1) {
      const target = restWords[0];
      const pkg = findUserPackageByQuery(userId, target);
      if (!pkg) {
        await message.reply(
          `❌ Aucun colis trouvé pour \`${target}\`. Exemple : \`transporteur #3 chronopost\` ou \`transporteur #2 colisprive 75001\``
        );
        return;
      }

      if (restWords.length === 1) {
        await message.reply(buildCarrierPickerMessage(pkg));
        return;
      }

      // Extraire un éventuel code postal à la fin (ex: "transporteur #2 colis prive 75001")
      const argsAfterTarget = restWords.slice(1);
      let inlineCp = null;
      if (argsAfterTarget.length >= 2 && /^\d{5}$/.test(argsAfterTarget[argsAfterTarget.length - 1])) {
        inlineCp = argsAfterTarget.pop();
      }

      const carrierInput = argsAfterTarget.join(" ");
      const resolvedCarrier = resolveCarrierAlias(carrierInput);
      if (!resolvedCarrier) {
        await message.reply(
          `❌ Transporteur \`${carrierInput}\` non reconnu. Choisis-le directement dans le menu ci-dessous :`
        );
        await message.channel.send(buildCarrierPickerMessage(pkg));
        return;
      }

      const loading = await message.reply(
        `🔄 Changement de transporteur pour \`${pkg.tracking_id}\` vers **${getCarrierMeta(resolvedCarrier).name}**…`
      );
      const res = await changePackageCarrier(pkg, resolvedCarrier, { postalCode: inlineCp });
      await loading.delete().catch(() => {});

      const meta = getCarrierMeta(res.pkg.carrier, res.pkg.carrier_label);
      const payload = buildPackageMessage(res.pkg, res.trackingData, {
        mode: "view",
        cardBuffer: res.cardBuffer,
      });
      payload.content = `✅ Transporteur de **${res.pkg.name || res.pkg.tracking_id}** (\`#${res.pkg.id}\`) mis à jour vers **${meta.emoji} ${meta.name}** :`;
      const sent = await message.channel.send(payload);
      if (sent?.id && sent?.channelId) {
        savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
      }
      updateBotPresence(message.client);
      return;
    }

    // 9. Extraction automatique de numéro(s) de suivi (texte libre ou liens)
    const requests = extractTrackingRequestsFromText(raw);
    if (requests.length === 0) {
      await message.reply(
        "💡 Envoie-moi directement un **numéro de suivi** (ex: `AB123456789FR` ou `6A12345678901 Clavier`) ou colle un lien de suivi.\n" +
          "Commandes rapides : `liste` · `refresh` · `archives` · `cp <code postal>` · `transporteur #id <nom>` · `aide`"
      );
      return;
    }

    // Limiter à 5 colis par message pour éviter le spam API
    const batch = requests.slice(0, 5);
    if (requests.length > 5) {
      await message.reply(`ℹ️ ${requests.length} numéros détectés — je traite les 5 premiers.`);
    }

    for (const req of batch) {
      await message.channel.sendTyping().catch(() => {});
      const searchingMsg = await message.channel.send(
        `🔎 Recherche du transporteur pour \`${req.trackingId}\`…`
      );

      try {
        const result = await registerPackageForUser(userId, req.trackingId, {
          name: req.name,
          postalCode: req.postalCode,
        });

        // Supprimer le message temporaire "Recherche..." pour garder un fil MP ultra propre
        await searchingMsg.delete().catch(() => {});

        if (result.outcome === "not_found") {
          await message.channel.send(buildNotFoundMessage(result.detection, result.requestedName));
        } else {
          updateBotPresence(message.client);
          const payload = buildPackageMessage(result.pkg, result.trackingData, {
            mode: result.outcome === "already_tracked" ? "already_tracked" : "added",
            changes: result.changes || null,
            cardBuffer: result.cardBuffer,
          });
          const sent = await message.channel.send(payload);
          if (sent?.id && sent?.channelId && result.pkg?.id) {
            savePackageLiveMessage(result.pkg.id, sent.channelId, sent.id);
          }
        }
      } catch (err) {
        logger.error("DM", `Erreur traitement ${req.trackingId}`, err);
        await searchingMsg
          .edit(`❌ Erreur lors de la recherche pour \`${req.trackingId}\` : ${err.message}`)
          .catch(() => {});
      }
    }
  } catch (err) {
    logger.error("DM", "Erreur inattendue dans handleDirectMessage", err);
    await message.reply("❌ Une erreur est survenue lors du traitement de ton message.").catch(() => {});
  }
}
