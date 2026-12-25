'use strict';

const { ActivityType, Client, Events, GatewayIntentBits, MessageFlags, Options, PermissionFlagsBits } = require('discord.js');
const { ID, LOGO_PATH, offerView, aboutView, licenseView } = require('./views');
const { publishPanel, PANELS } = require('./panel');
const { openTicket, askClose, confirmClose } = require('./tickets');
const { buildCommands, handleCommand, handleModal, panelPayload, infoView } = require('./commands');
const { startPaymentWatch } = require('./payments');
const { startSupportWatch, hasMembersIntent } = require('./support');
const log = require('./log');

// Voir le salon, Envoyer des messages, Gérer les salons, Intégrer des liens,
// Joindre des fichiers, Voir les anciens messages ; Gérer les rôles si /client ou
// le rôle de soutien est actif.
function invitePermissions(config) {
  let permissions =
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.EmbedLinks |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.ReadMessageHistory;
  if (config.clientRoleId || config.supportRole) permissions |= PermissionFlagsBits.ManageRoles;
  return permissions.toString();
}

function createClient({ membersIntent }) {
  return new Client({
    intents: [GatewayIntentBits.Guilds, ...(membersIntent ? [GatewayIntentBits.GuildMembers] : [])],
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 25 }),
    presence: { activities: [{ type: ActivityType.Custom, name: 'reka.help', state: 'reka.help' }] },
  });
}

function logoUrl(client) {
  return client.user.avatar ? client.user.displayAvatarURL({ extension: 'png', size: 256 }) : undefined;
}

async function ensureAvatar(client) {
  if (client.user.avatar) return;
  try {
    await client.user.setAvatar(LOGO_PATH);
    log.info('Avatar du bot défini avec le logo REKA.');
  } catch (err) {
    log.warn(`Avatar non défini : ${err.message}`);
  }
}

/** Enregistre les commandes sur un serveur. Visibles tout de suite, contrairement aux commandes globales. */
async function registerCommands(guild, commands) {
  try {
    await guild.commands.set(commands.map((command) => command.toJSON()));
    log.info(`Commandes disponibles sur « ${guild.name} » : ${commands.map((command) => `/${command.name}`).join(' ')}`);
  } catch (err) {
    if (err.code === 50001) {
      log.error(
        `Discord refuse les commandes sur « ${guild.name} » : le bot a été invité sans la permission ` +
          "applications.commands. Réinvite-le avec le lien d'invitation ci-dessus, sans l'expulser.",
      );
    } else {
      log.error(`Commandes non enregistrées sur « ${guild.name} » : ${err.message}`);
    }
  }
}

async function registerAllCommands(client, config, commands) {
  let guilds = [...client.guilds.cache.values()];
  if (config.guildId) {
    guilds = guilds.filter((guild) => guild.id === config.guildId);
    if (guilds.length === 0) {
      log.error(`Le bot n'est pas sur le serveur ${config.guildId} (guildId) : ajoute-le avec le lien d'invitation ci-dessus.`);
    }
  } else if (guilds.length === 0) {
    log.warn("Le bot n'est sur aucun serveur : ajoute-le avec le lien d'invitation ci-dessus.");
  }
  for (const guild of guilds) await registerCommands(guild, commands);
  // Retire d'éventuelles commandes globales d'une ancienne version, qui feraient doublon.
  await client.application.commands.set([]).catch(() => {});
}

/** Publie ou met à jour le panneau des tarifs et celui des commandes dans leurs salons. */
async function syncPanels(client, config) {
  for (const [kind, { label, choice, setting }] of Object.entries(PANELS)) {
    if (!config[setting]) {
      log.info(`${setting} est vide : utilise /panneau type:${choice} pour publier le panneau ${label}.`);
      continue;
    }
    try {
      const channel = await client.channels.fetch(config[setting]);
      const { updated } = await publishPanel(channel, kind, panelPayload(kind, config, channel.guild));
      log.info(`Panneau ${label} ${updated ? 'mis à jour' : 'publié'} dans #${channel.name}.`);
    } catch (err) {
      log.error(`Panneau ${label} non publié (${setting}) : ${err.message}`);
    }
  }
}

async function handleButton(interaction, config) {
  const [, kind, action, extra] = interaction.customId.split(':');
  const context = { userId: interaction.user.id, logoUrl: logoUrl(interaction.client) };
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const findOffer = (id) => config.offers.find((offer) => offer.id === id);

  if (kind === 'view') {
    if (action === 'version') {
      await interaction.deferReply(ephemeral);
      return interaction.editReply(await infoView('version', config, context));
    }
    const view = await infoView(action, config, context);
    if (!view) return interaction.reply({ ...ephemeral, content: "Cette réponse n'est plus disponible." });
    return interaction.reply({ ...ephemeral, ...view });
  }
  if (kind === 'offer') {
    const offer = findOffer(action);
    if (!offer) return interaction.reply({ ...ephemeral, content: "Cette offre n'est plus disponible." });
    return interaction.reply({ ...ephemeral, ...offerView(offer, config, context) });
  }
  if (interaction.customId === ID.about) return interaction.reply({ ...ephemeral, ...aboutView(config, context) });
  if (interaction.customId === ID.license) return interaction.reply({ ...ephemeral, ...licenseView(config, context) });
  if (kind === 'ticket' && action === 'open') return openTicket(interaction, config, findOffer(extra), context.logoUrl);
  if (interaction.customId === ID.ticketClose) return askClose(interaction, config);
  if (interaction.customId === ID.ticketConfirm) return confirmClose(interaction, config);
  return undefined;
}

function explain(err) {
  if (err?.code === 50013) return "Le bot n'a pas les permissions nécessaires pour cette action.";
  if (err?.code === 50001) return "Le bot n'a pas accès à ce salon.";
  if (err?.message?.startsWith('Permissions manquantes') || err?.message?.startsWith("Ce salon n'accepte")) return err.message;
  return 'Une erreur est survenue. Réessaie dans un instant.';
}

async function start(config, { token, stripeKey }) {
  // Seul le rôle de soutien a besoin de voir les membres.
  const membersIntent = Boolean(config.supportRole) && (await hasMembersIntent(token));
  const client = createClient({ membersIntent });
  const commands = buildCommands(config, { stripeEnabled: Boolean(stripeKey) });

  if (stripeKey) {
    log.info('Vérification des paiements Stripe activée (/paiement).');
    if (stripeKey.startsWith('sk_')) log.warn('Conseil : utilise une clé Stripe restreinte (rk_…) en lecture seule.');
  }

  client.once(Events.ClientReady, async (ready) => {
    log.info(`Connecté en tant que ${ready.user.tag}.`);
    log.info(
      `Lien d'invitation : https://discord.com/oauth2/authorize?client_id=${ready.user.id}` +
        `&scope=bot%20applications.commands&permissions=${invitePermissions(config)}`,
    );
    await registerAllCommands(ready, config, commands);
    await syncPanels(ready, config);
    startPaymentWatch(ready, config, stripeKey, { logoUrl: () => logoUrl(ready) });
    startSupportWatch(ready, config, { membersIntent });
    // En dernier : un changement d'avatar limité par Discord ne doit rien bloquer.
    ensureAvatar(ready);
  });

  client.on(Events.GuildCreate, (guild) => {
    log.info(`Ajouté au serveur « ${guild.name} ».`);
    if (!config.guildId || guild.id === config.guildId) registerCommands(guild, commands);
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inGuild()) return;
    try {
      const context = { userId: interaction.user.id, logoUrl: logoUrl(interaction.client), stripeKey };
      if (interaction.isChatInputCommand()) return await handleCommand(interaction, config, context);
      if (interaction.isModalSubmit()) return await handleModal(interaction, config, context);
      if (interaction.isButton() && interaction.customId.startsWith(ID.PREFIX)) return await handleButton(interaction, config);
    } catch (err) {
      log.error(`Interaction ${interaction.customId ?? interaction.commandName} : ${err.stack || err}`);
      const reply = { content: explain(err), flags: MessageFlags.Ephemeral };
      if (interaction.deferred) await interaction.editReply({ content: reply.content }).catch(() => {});
      else if (interaction.replied) await interaction.followUp(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
    return undefined;
  });

  client.on(Events.Error, (err) => log.error(`Client : ${err.message}`));
  client.on(Events.ShardDisconnect, () => log.warn('Déconnecté de Discord, reconnexion automatique.'));

  const stop = () => {
    log.info('Arrêt du bot.');
    client.destroy().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  await client.login(token);
  return client;
}

module.exports = { start, handleButton };
