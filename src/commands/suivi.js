import {
  ApplicationIntegrationType,
  AttachmentBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { config, getCarrierMeta } from "../config.js";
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
import { detectAndTrack } from "../trackers/index.js";
import {
  buildHelpEmbed,
  buildMorningBriefMessage,
  buildNotFoundMessage,
  buildPackageListMessage,
  buildPackageMessage,
} from "../services/messageBuilder.js";
import {
  buildCardSafe,
  changePackageCarrier,
  registerPackageForUser,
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

const CARRIER_CHOICES = [
  { name: "Chronopost", value: "chronopost" },
  { name: "Colissimo", value: "colissimo" },
  { name: "La Poste", value: "laposte" },
  { name: "Colis Privé", value: "colisprive" },
  { name: "GLS", value: "gls" },
  { name: "Cainiao / AliExpress / Temu", value: "cainiao" },
  { name: "bpost", value: "bpost" },
  { name: "PostNL", value: "postnl" },
  { name: "Mondial Relay", value: "mondialrelay" },
  { name: "DPD", value: "dpd" },
  { name: "DHL", value: "dhl" },
  { name: "UPS", value: "ups" },
  { name: "FedEx", value: "fedex" },
  { name: "Relais Colis", value: "relaiscolis" },
  { name: "Vinted Go", value: "vintedgo" },
  { name: "Amazon Logistics", value: "amazon" },
];

export const data = new SlashCommandBuilder()
  .setName("suivi")
  .setDescription("Suivi automatique de tes colis multi-transporteurs")
  .setContexts([
    InteractionContextType.Guild,
    InteractionContextType.BotDM,
    InteractionContextType.PrivateChannel,
  ])
  .setIntegrationTypes([
    ApplicationIntegrationType.GuildInstall,
    ApplicationIntegrationType.UserInstall,
  ])
  .addSubcommand((sub) =>
    sub
      .setName("ajouter")
      .setDescription("Détecter le transporteur (ou le choisir) et suivre un colis")
      .addStringOption((opt) =>
        opt
          .setName("numero")
          .setDescription("Numéro de suivi du colis")
          .setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName("nom")
          .setDescription("Nom personnalisé pour ce colis (optionnel)")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("transporteur")
          .setDescription("Forcer un transporteur spécifique (optionnel, défaut : auto)")
          .setRequired(false)
          .addChoices({ name: "Auto (détection)", value: "auto" }, ...CARRIER_CHOICES)
      )
      .addStringOption((opt) =>
        opt
          .setName("codepostal")
          .setDescription("Code postal de livraison (utile pour Colis Privé)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("transporteur")
      .setDescription("Corriger le transporteur d'un colis existant")
      .addStringOption((opt) =>
        opt.setName("colis").setDescription("ID (#3), numéro de suivi ou nom").setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName("transporteur")
          .setDescription("Le vrai transporteur du colis")
          .setRequired(true)
          .addChoices(...CARRIER_CHOICES)
      )
      .addStringOption((opt) =>
        opt
          .setName("codepostal")
          .setDescription("Code postal de livraison (requis pour Colis Privé)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("codepostal")
      .setDescription("Enregistrer ton code postal par défaut (pour le suivi auto Colis Privé)")
      .addStringOption((opt) =>
        opt
          .setName("code")
          .setDescription("Ton code postal (ex : 75001) — laisser vide pour consulter")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub.setName("liste").setDescription("Afficher tous tes colis en cours de suivi")
  )
  .addSubcommand((sub) =>
    sub
      .setName("verifier")
      .setDescription("Vérifier un numéro instantanément sans l'enregistrer")
      .addStringOption((opt) =>
        opt
          .setName("numero")
          .setDescription("Numéro de suivi à consulter")
          .setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName("codepostal")
          .setDescription("Code postal (utile pour Colis Privé)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub.setName("actualiser").setDescription("Forcer la vérification immédiate de tous tes colis")
  )
  .addSubcommand((sub) =>
    sub
      .setName("renommer")
      .setDescription("Renommer un colis suivi")
      .addStringOption((opt) =>
        opt.setName("colis").setDescription("ID (#1) ou numéro de suivi").setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName("nom").setDescription("Nouveau nom du colis").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("supprimer")
      .setDescription("Arrêter de suivre un colis")
      .addStringOption((opt) =>
        opt.setName("colis").setDescription("ID (#1), numéro de suivi ou nom").setRequired(true)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("code")
      .setDescription("Enregistrer ou effacer le code de retrait / Chrono Pass d'un colis")
      .addStringOption((opt) =>
        opt.setName("colis").setDescription("ID (#1), numéro de suivi ou nom").setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName("valeur")
          .setDescription("Code retrait / Chrono Pass / PIN (laisser vide pour effacer)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub.setName("stats").setDescription("Voir tes statistiques et délais moyens par transporteur")
  )
  .addSubcommand((sub) =>
    sub.setName("sante").setDescription("État de santé du bot, canaux actifs, IMAP et SQLite")
  )
  .addSubcommand((sub) =>
    sub.setName("emails").setDescription("Forcer une synchronisation immédiate des e-mails IMAP")
  )
  .addSubcommand((sub) =>
    sub.setName("briefing").setDescription("Afficher le récapitulatif synthétique de tous tes colis actifs")
  )
  .addSubcommand((sub) =>
    sub
      .setName("tester")
      .setDescription("Tester tes canaux externes (Webhook, Home Assistant, SMS Free, ntfy)")
      .addStringOption((opt) =>
        opt
          .setName("canal")
          .setDescription("Canal à tester (défaut : tous)")
          .setRequired(false)
          .addChoices(
            { name: "Tous les canaux configurés", value: "all" },
            { name: "Webhook (n8n / Discord / Homelab)", value: "webhook" },
            { name: "Home Assistant", value: "homeassistant" },
            { name: "SMS Free Mobile", value: "sms" },
            { name: "ntfy.sh", value: "ntfy" }
          )
      )
  )
  .addSubcommand((sub) =>
    sub.setName("exporter").setDescription("Télécharger l'historique de tes colis en CSV (compatible Excel FR)")
  )
  .addSubcommand((sub) =>
    sub.setName("archives").setDescription("Voir tes colis déjà livrés ou archivés")
  )
  .addSubcommand((sub) =>
    sub.setName("aide").setDescription("Afficher le guide d'utilisation du bot")
  );

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();
  const userId = interaction.user.id;

  switch (sub) {
    case "ajouter": {
      await interaction.deferReply();
      const numero = interaction.options.getString("numero", true);
      const nom = interaction.options.getString("nom") || null;
      const transporteur = interaction.options.getString("transporteur") || "auto";
      const codepostal = interaction.options.getString("codepostal") || null;

      const result = await registerPackageForUser(userId, numero, {
        name: nom,
        carrier: transporteur,
        postalCode: codepostal,
      });
      if (result.outcome === "not_found") {
        await interaction.editReply(buildNotFoundMessage(result.detection, result.requestedName));
        return;
      }

      updateBotPresence(interaction.client);
      const payload = buildPackageMessage(result.pkg, result.trackingData, {
        mode: result.outcome === "already_tracked" ? "already_tracked" : "added",
        changes: result.changes || null,
        cardBuffer: result.cardBuffer,
      });
      const sent = await interaction.editReply(payload);
      if (sent?.id && sent?.channelId && result.pkg?.id) {
        savePackageLiveMessage(result.pkg.id, sent.channelId, sent.id);
      }
      return;
    }

    case "transporteur": {
      await interaction.deferReply();
      const query = interaction.options.getString("colis", true);
      const transporteur = interaction.options.getString("transporteur", true);
      const codepostal = interaction.options.getString("codepostal") || null;

      const pkg = findUserPackageByQuery(userId, query);
      if (!pkg) {
        await interaction.editReply(`❌ Aucun colis trouvé pour \`${query}\`.`);
        return;
      }

      const res = await changePackageCarrier(pkg, transporteur, { postalCode: codepostal });
      const meta = getCarrierMeta(res.pkg.carrier, res.pkg.carrier_label);
      const payload = buildPackageMessage(res.pkg, res.trackingData, {
        mode: "view",
        cardBuffer: res.cardBuffer,
      });
      payload.content = `✅ Transporteur de **${res.pkg.name || res.pkg.tracking_id}** (\`#${res.pkg.id}\`) modifié en **${meta.emoji} ${meta.name}** :`;

      const sent = await interaction.editReply(payload);
      if (sent?.id && sent?.channelId && res.pkg?.id) {
        savePackageLiveMessage(res.pkg.id, sent.channelId, sent.id);
      }
      updateBotPresence(interaction.client);
      return;
    }

    case "codepostal": {
      const code = interaction.options.getString("code")?.trim();
      if (!code) {
        const current = getUserDefaultPostalCode(userId);
        await interaction.reply({
          content: current
            ? `📮 Ton code postal par défaut est \`${current}\` (utilisé automatiquement pour Colis Privé).`
            : "📮 Aucun code postal par défaut enregistré. Utilise `/suivi codepostal code:75001` ou tape `cp 75001` en MP.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!/^[A-Za-z0-9\-]{4,10}$/.test(code)) {
        await interaction.reply({
          content: "❌ Code postal invalide (ex : `75001`).",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      setUserDefaultPostalCode(userId, code);
      await interaction.reply({
        content: `✅ Code postal par défaut enregistré : \`${code}\`. Tes colis **Colis Privé** seront maintenant suivis automatiquement !`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    case "liste": {
      const packages = getActivePackagesByUser(userId);
      await interaction.reply(buildPackageListMessage(packages, { archived: false }));
      return;
    }

    case "verifier": {
      await interaction.deferReply();
      const numero = interaction.options.getString("numero", true);
      const codepostal =
        interaction.options.getString("codepostal") || getUserDefaultPostalCode(userId);
      const result = await detectAndTrack(numero, { postalCode: codepostal });
      if (!result.found) {
        await interaction.editReply(buildNotFoundMessage(result));
        return;
      }

      const cardBuffer = await buildCardSafe(result, null);
      const payload = buildPackageMessage(null, result, { mode: "check", cardBuffer });
      await interaction.editReply(payload);
      return;
    }

    case "actualiser": {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const packages = getActivePackagesByUser(userId);
      if (packages.length === 0) {
        await interaction.editReply("📭 Aucun colis actif à actualiser.");
        return;
      }

      await interaction.editReply(`🔄 Vérification de **${packages.length}** colis…`);
      let updates = 0;
      let errors = 0;

      for (const pkg of packages) {
        const res = await checkSinglePackageAndNotify(interaction.client, pkg, { notify: true });
        if (res?.error) errors++;
        else if (res?.changes?.hasChanges) updates++;
        await new Promise((r) => setTimeout(r, 700));
      }

      await interaction.editReply(
        `✅ **${packages.length}** colis vérifié(s)` +
          (updates > 0 ? ` — **${updates}** mise(s) à jour envoyée(s) en MP !` : " — aucune nouvelle modification.") +
          (errors > 0 ? `\n⚠️ ${errors} erreur(s) temporaire(s).` : "")
      );
      return;
    }

    case "renommer": {
      const query = interaction.options.getString("colis", true);
      const nom = interaction.options.getString("nom", true).trim();
      const pkg = findUserPackageByQuery(userId, query);
      if (!pkg) {
        await interaction.reply({
          content: `❌ Aucun colis trouvé pour \`${query}\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const updated = renamePackage(pkg.id, nom);
      await interaction.reply({
        content: `✏️ Colis \`#${updated.id}\` (\`${updated.tracking_id}\`) renommé en **${updated.name}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    case "supprimer": {
      const query = interaction.options.getString("colis", true);
      const pkg = findUserPackageByQuery(userId, query);
      if (!pkg) {
        await interaction.reply({
          content: `❌ Aucun colis trouvé pour \`${query}\`.`,
          flags: MessageFlags.Ephemeral,
        });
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

    case "code": {
      const query = interaction.options.getString("colis", true);
      const valeur = interaction.options.getString("valeur")?.trim() || null;
      const pkg = findUserPackageByQuery(userId, query);
      if (!pkg) {
        await interaction.reply({
          content: `❌ Aucun colis trouvé pour \`${query}\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const updated = setPackagePickupCode(pkg.id, valeur);
      await interaction.reply({
        content: updated.pickup_code
          ? `🔑 Code de retrait enregistré pour **${updated.name || updated.tracking_id}** (\`#${updated.id}\`) : \`${updated.pickup_code}\`.`
          : `🔑 Code de retrait effacé pour **${updated.name || updated.tracking_id}** (\`#${updated.id}\`).`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    case "stats": {
      const stats = computeUserStats(userId);
      await interaction.reply({ embeds: [buildStatsEmbed(stats)] });
      return;
    }

    case "sante": {
      await interaction.reply({ embeds: [buildHealthEmbed(interaction.client)], flags: MessageFlags.Ephemeral });
      return;
    }

    case "emails": {
      if (!config.imap.enabled) {
        await interaction.reply({
          content:
            "📧 L'import automatique par e-mail (IMAP) n'est pas configuré (`IMAP_USER` + `IMAP_PASS` dans `.env`).",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const res = await triggerImapSync(interaction.client);
      if (!res.ok) {
        await interaction.editReply(`⚠️ Erreur IMAP : ${res.error || res.reason}`);
        return;
      }
      const s = res.stats;
      await interaction.editReply(
        `✅ Sync IMAP (${config.imap.host} · \`${config.imap.mailbox}\`) : **${s.checked}** e-mail(s) analysé(s) · **${s.added}** colis ajouté(s) · **${s.codesUpdated}** code(s) retrait mis à jour.`
      );
      return;
    }

    case "briefing": {
      const packages = getActivePackagesByUser(userId);
      if (packages.length === 0) {
        await interaction.reply({ content: "📭 Aucun colis actif pour le briefing.", flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply(buildMorningBriefMessage(packages));
      return;
    }

    case "tester": {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const canal = interaction.options.getString("canal") || "all";
      const results = await testExternalChannels(canal);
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
      await interaction.editReply(`🧪 **Test des canaux externes**\n${lines.join("\n")}`);
      return;
    }

    case "exporter": {
      const csvBuf = buildPackagesCsv(userId);
      const dateStr = new Date().toISOString().slice(0, 10);
      const file = new AttachmentBuilder(csvBuf, { name: `colis-export-${dateStr}.csv` });
      await interaction.reply({
        content: "📄 Voici l'export CSV (UTF-8 Excel FR) de tous tes colis suivis et archivés :",
        files: [file],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    case "archives": {
      const archived = getArchivedPackagesByUser(userId, 15);
      await interaction.reply(buildPackageListMessage(archived, { archived: true }));
      return;
    }

    case "aide": {
      await interaction.reply({ embeds: [buildHelpEmbed()], flags: MessageFlags.Ephemeral });
    }
  }
}
