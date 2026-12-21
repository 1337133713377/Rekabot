'use strict';

const { ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { ticketWelcome, ticketConfirmView } = require('./views');

const TOPIC_PREFIX = 'Ticket REKA';
const OWNER_IN_TOPIC = /\[(\d{17,20})\]$/;

const MEMBER_ACCESS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.EmbedLinks,
];
const BOT_ACCESS = [...MEMBER_ACCESS, PermissionFlagsBits.ManageChannels];

// Évite deux tickets pour la même personne en cas de double clic.
const opening = new Set();

function ticketOwner(channel) {
  if (channel?.type !== ChannelType.GuildText || !channel.topic?.startsWith(TOPIC_PREFIX)) return null;
  return channel.topic.match(OWNER_IN_TOPIC)?.[1] ?? null;
}

function channelName(user) {
  const slug = user.username
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `ticket-${slug || user.id}`;
}

function isStaff(interaction, config) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) return true;
  const roles = interaction.member?.roles;
  const ids = roles?.cache ? [...roles.cache.keys()] : Array.isArray(roles) ? roles : [];
  return ids.some((id) => config.tickets.staffRoleIds.includes(id));
}

async function openTicket(interaction, config, offer, logoUrl) {
  const { guild, user } = interaction;
  const ephemeral = { flags: MessageFlags.Ephemeral };

  if (!config.tickets.enabled || !guild) {
    return interaction.reply({ ...ephemeral, content: 'Les tickets ne sont pas disponibles pour le moment.' });
  }

  const existing = guild.channels.cache.find((channel) => ticketOwner(channel) === user.id);
  if (existing) {
    return interaction.reply({ ...ephemeral, content: `Tu as déjà un ticket ouvert : ${existing}` });
  }
  if (opening.has(user.id)) {
    return interaction.reply({ ...ephemeral, content: 'Ton ticket est en cours de création.' });
  }

  opening.add(user.id);
  try {
    await interaction.deferReply(ephemeral);

    const staffRoleIds = config.tickets.staffRoleIds.filter((id) => guild.roles.cache.has(id));
    const parent = config.tickets.categoryId && guild.channels.cache.get(config.tickets.categoryId);

    const channel = await guild.channels.create({
      name: channelName(user),
      type: ChannelType.GuildText,
      parent: parent?.type === ChannelType.GuildCategory ? parent.id : undefined,
      topic: `${TOPIC_PREFIX} · ${user.username} [${user.id}]`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.client.user.id, allow: BOT_ACCESS },
        { id: user.id, allow: MEMBER_ACCESS },
        ...staffRoleIds.map((id) => ({ id, allow: MEMBER_ACCESS })),
      ],
      reason: `Ticket ouvert par ${user.username} (${user.id})`,
    });

    await channel.send(ticketWelcome({ ...config, tickets: { ...config.tickets, staffRoleIds } }, { userId: user.id, offer, logoUrl }));
    return interaction.editReply({ content: `Ton ticket est ouvert : ${channel}` });
  } finally {
    opening.delete(user.id);
  }
}

async function askClose(interaction, config) {
  const owner = ticketOwner(interaction.channel);
  if (!owner) {
    return interaction.reply({ flags: MessageFlags.Ephemeral, content: "Ce salon n'est pas un ticket." });
  }
  if (owner !== interaction.user.id && !isStaff(interaction, config)) {
    return interaction.reply({ flags: MessageFlags.Ephemeral, content: "Seuls l'auteur du ticket et l'équipe peuvent le fermer." });
  }
  return interaction.reply({ flags: MessageFlags.Ephemeral, ...ticketConfirmView() });
}

async function confirmClose(interaction, config) {
  const channel = interaction.channel;
  const owner = ticketOwner(channel);
  if (!owner || (owner !== interaction.user.id && !isStaff(interaction, config))) {
    return interaction.update({ content: 'Fermeture impossible.', components: [] });
  }
  await interaction.update({ content: 'Fermeture du ticket.', components: [] });
  await channel.delete(`Ticket fermé par ${interaction.user.username} (${interaction.user.id})`);
}

module.exports = { openTicket, askClose, confirmClose };
