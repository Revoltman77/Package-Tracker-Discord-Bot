import { AttachmentBuilder } from "discord.js";
import { config, getCarrierMeta, isUserAllowed } from "../config.js";
import {
  findUserPackageByQuery,
  getActivePackagesByUser,
  getArchivedPackagesByUser,
  getUserDefaultPostalCode,
  renamePackage,
  savePackageLiveMessage,
  setPackagePickupCode,
  setUserDefaultPostalCode,
} from "../database.js";
import { extractTrackingRequestsFromText } from "../trackers/detector.js";
import {
  buildCarrierPickerMessage,
  buildHelpEmbed,
  buildMorningBriefMessage,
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
  triggerImapSync,
  updateBotPresence,
} from "../services/scheduler.js";
import { buildPackagesCsv, buildStatsEmbed, computeUserStats } from "../services/statsService.js";
import { buildHealthEmbed } from "../services/healthServer.js";
import { testExternalChannels } from "../services/notifications.js";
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

    // 3b. Statistiques de livraison
    if (["stats", "statistiques", "stat"].includes(lower)) {
      const stats = computeUserStats(userId);
      await message.reply({ embeds: [buildStatsEmbed(stats)] });
      return;
    }

    // 3c. Santé du bot
    if (["sante", "santé", "health", "ping"].includes(lower)) {
      await message.reply({ embeds: [buildHealthEmbed(message.client)] });
      return;
    }

    // 3d. Briefing manuel
    if (["brief", "briefing"].includes(lower)) {
      const packages = getActivePackagesByUser(userId);
      if (packages.length === 0) {
        await message.reply("📭 Aucun colis actif pour le briefing.");
        return;
      }
      await message.reply(buildMorningBriefMessage(packages));
      return;
    }

    // 3e. Synchronisation manuelle e-mail IMAP
    if (["emails", "email", "mail", "mails", "imap"].includes(lower)) {
      if (!config.imap.enabled) {
        await message.reply(
          "📧 L'import automatique par e-mail (IMAP) est désactivé.\nRenseigne `IMAP_USER` et `IMAP_PASS` dans `.env` (ex. mot de passe d'application Gmail) pour l'activer !"
        );
        return;
      }
      const loading = await message.reply(`📧 Synchronisation IMAP sur **${config.imap.host}** (\`${config.imap.mailbox}\`)…`);
      const res = await triggerImapSync(message.client);
      if (!res.ok) {
        await loading.edit(`⚠️ Synchronisation IMAP interrompue : ${res.error || res.reason}`).catch(() => {});
        return;
      }
      const s = res.stats;
      await loading
        .edit(
          `✅ Synchronisation IMAP terminée : **${s.checked}** nouveau(x) e-mail(s) analysé(s) · **${s.added}** colis ajouté(s) · **${s.codesUpdated}** code(s) retrait mis à jour.`
        )
        .catch(() => {});
      return;
    }

    // 3f. Export CSV Excel FR
    if (["export", "exporter", "csv"].includes(lower)) {
      const csvBuf = buildPackagesCsv(userId);
      const dateStr = new Date().toISOString().slice(0, 10);
      const file = new AttachmentBuilder(csvBuf, { name: `colis-export-${dateStr}.csv` });
      await message.reply({
        content: "📄 Voici l'export CSV (UTF-8 Excel FR) de tous tes colis :",
        files: [file],
      });
      return;
    }

    // 3g. Test des canaux externes (Webhook / Home Assistant / SMS / ntfy)
    if (["tester", "test"].includes(cmd)) {
      const target = (restWords[0] || "all").toLowerCase();
      const normalizedTarget = ["webhook", "homeassistant", "ha", "sms", "ntfy"].includes(target)
        ? target === "ha"
          ? "homeassistant"
          : target
        : "all";
      const loading = await message.reply("🧪 Test des canaux externes en cours…");
      const results = await testExternalChannels(normalizedTarget);
      const lines = [];
      const fmt = (label, res) => {
        if (!res) return;
        if (res.skipped) lines.push(`⚪ **${label}** : non configuré (${res.reason})`);
        else if (res.ok) lines.push(`✅ **${label}** : OK${res.latencyMs ? ` (${res.latencyMs} ms)` : ""}`);
        else lines.push(`❌ **${label}** : échec (${res.error || res.results?.find((r) => !r.ok)?.error || "erreur"})`);
      };
      fmt("Webhook", results.webhook);
      fmt("Home Assistant", results.homeAssistant);
      fmt("SMS Free Mobile", results.sms);
      fmt("ntfy.sh", results.ntfy);
      await loading.edit(`🧪 **Test des canaux externes**\n${lines.join("\n")}`).catch(() => {});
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

    // 6b. Enregistrer / consulter / effacer le code de retrait / Chrono Pass (ex: "code #1 4829")
    if (["code", "pin", "chronopass", "retrait"].includes(cmd) && restWords.length >= 1) {
      const target = restWords[0];
      const pkg = findUserPackageByQuery(userId, target);
      if (!pkg) {
        await message.reply(`❌ Aucun colis trouvé pour \`${target}\`. Exemple : \`code #1 4829\``);
        return;
      }
      if (restWords.length === 1) {
        await message.reply(
          pkg.pickup_code
            ? `🔑 Code de retrait pour **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`) : \`${pkg.pickup_code}\``
            : `🔑 Aucun code enregistré pour **${pkg.name || pkg.tracking_id}** (\`#${pkg.id}\`). Ajoute-le avec \`code #${pkg.id} 4829\`.`
        );
        return;
      }
      const rawCode = restWords.slice(1).join(" ").trim();
      const cleared = ["off", "none", "aucun", "suppr", "effacer", "-"].includes(rawCode.toLowerCase());
      const updated = setPackagePickupCode(pkg.id, cleared ? null : rawCode);
      await message.reply(
        updated.pickup_code
          ? `🔑 Code de retrait enregistré pour **${updated.name || updated.tracking_id}** (\`#${updated.id}\`) : \`${updated.pickup_code}\` (affiché automatiquement sur les alertes jour J / point relais).`
          : `🔑 Code de retrait effacé pour **${updated.name || updated.tracking_id}** (\`#${updated.id}\`).`
      );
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
