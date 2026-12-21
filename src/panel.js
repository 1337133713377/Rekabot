'use strict';

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { ID, panelMessage } = require('./views');

const POSTABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const REQUIRED = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
  [PermissionFlagsBits.AttachFiles, 'Joindre des fichiers'],
  [PermissionFlagsBits.ReadMessageHistory, "Voir les anciens messages"],
];

function isPanel(message) {
  return (
    message.author.id === message.client.user.id &&
    message.components.some((row) => row.components?.some((c) => c.customId?.startsWith(ID.PREFIX)))
  );
}

/** Permissions du bot qui manquent dans ce salon, en clair. */
function missingPermissions(channel) {
  const perms = channel.permissionsFor(channel.client.user);
  return REQUIRED.filter(([flag]) => !perms?.has(flag)).map(([, label]) => label);
}

/**
 * Publie le panneau dans le salon, ou met à jour celui qui y est déjà.
 * Retourne { message, updated }.
 */
async function publishPanel(channel, config) {
  if (!POSTABLE.includes(channel.type)) throw new Error("Ce salon n'accepte pas de panneau (salon textuel attendu).");
  const missing = missingPermissions(channel);
  if (missing.length) throw new Error(`Permissions manquantes dans #${channel.name} : ${missing.join(', ')}.`);

  const payload = panelMessage(config);
  const recent = await channel.messages.fetch({ limit: 50 });
  const existing = recent.find(isPanel);

  if (existing) {
    await existing.edit({ ...payload, attachments: [] });
    return { message: existing, updated: true };
  }
  return { message: await channel.send(payload), updated: false };
}

module.exports = { publishPanel, missingPermissions, isPanel, POSTABLE };
