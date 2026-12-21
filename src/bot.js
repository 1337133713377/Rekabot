'use strict';

const {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  MessageFlags,
  Options,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const { ID, LOGO_PATH, offerView, aboutView, licenseView } = require('./views');
const { publishPanel, POSTABLE } = require('./panel');
const { openTicket, askClose, confirmClose } = require('./tickets');
const log = require('./log');

// Voir le salon, Envoyer des messages, Gérer les salons, Intégrer des liens,
// Joindre des fichiers, Voir les anciens messages.
const INVITE_PERMISSIONS = (
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.ReadMessageHistory
).toString();

const commands = [
  new SlashCommandBuilder()
    .setName('panneau')
    .setDescription('Publie ou met à jour le panneau des tarifs REKA.')
    .addChannelOption((option) =>
      option
        .setName('salon')
        .setDescription('Salon où publier le panneau (par défaut : ce salon)')
        .addChannelTypes(...POSTABLE),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild),
];

function createClient() {
  return new Client({
    intents: [GatewayIntentBits.Guilds],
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

async function registerCommands(client, config) {
  const data = commands.map((command) => command.toJSON());
  if (config.guildId) {
    const guild = await client.guilds.fetch(config.guildId);
    await guild.commands.set(data);
    log.info(`Commandes enregistrées sur le serveur ${guild.name}.`);
  } else {
    await client.application.commands.set(data);
    log.info('Commandes enregistrées sur tous les serveurs.');
  }
}

async function syncPanel(client, config) {
  if (!config.pricesChannelId) {
    log.info('pricesChannelId est vide : utilise /panneau dans le salon des prix.');
    return;
  }
  const channel = await client.channels.fetch(config.pricesChannelId);
  const { updated } = await publishPanel(channel, config);
  log.info(`Panneau ${updated ? 'mis à jour' : 'publié'} dans #${channel.name}.`);
}

async function handleCommand(interaction, config) {
  if (interaction.commandName !== 'panneau') return;
  const channel = interaction.options.getChannel('salon') ?? interaction.channel;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { message, updated } = await publishPanel(channel, config);
  await interaction.editReply(`Panneau ${updated ? 'mis à jour' : 'publié'} : ${message.url}`);
}

async function handleButton(interaction, config) {
  const [, kind, action, extra] = interaction.customId.split(':');
  const context = { userId: interaction.user.id, logoUrl: logoUrl(interaction.client) };
  const ephemeral = { flags: MessageFlags.Ephemeral };
  const findOffer = (id) => config.offers.find((offer) => offer.id === id);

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
}

function explain(err) {
  if (err?.code === 50013) return "Le bot n'a pas les permissions nécessaires pour cette action.";
  if (err?.code === 50001) return "Le bot n'a pas accès à ce salon.";
  if (err?.message?.startsWith('Permissions manquantes') || err?.message?.startsWith("Ce salon n'accepte")) return err.message;
  return 'Une erreur est survenue. Réessaie dans un instant.';
}

async function start(config, token) {
  const client = createClient();

  client.once(Events.ClientReady, async (ready) => {
    log.info(`Connecté en tant que ${ready.user.tag}.`);
    log.info(
      `Lien d'invitation : https://discord.com/oauth2/authorize?client_id=${ready.user.id}` +
        `&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`,
    );
    await ensureAvatar(ready);
    for (const [step, run] of [
      ['enregistrement des commandes', () => registerCommands(ready, config)],
      ['publication du panneau', () => syncPanel(ready, config)],
    ]) {
      try {
        await run();
      } catch (err) {
        log.error(`Échec de l'étape « ${step} » : ${err.message}`);
      }
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.inGuild()) return;
    try {
      if (interaction.isChatInputCommand()) return await handleCommand(interaction, config);
      if (interaction.isButton() && interaction.customId.startsWith(ID.PREFIX)) return await handleButton(interaction, config);
    } catch (err) {
      log.error(`Interaction ${interaction.isButton() ? interaction.customId : interaction.commandName} : ${err.stack || err}`);
      const reply = { content: explain(err), flags: MessageFlags.Ephemeral };
      if (interaction.deferred) await interaction.editReply({ content: reply.content }).catch(() => {});
      else if (interaction.replied) await interaction.followUp(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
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

module.exports = { start, commands, handleButton, handleCommand };
