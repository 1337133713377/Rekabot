'use strict';

const { ChannelType, PermissionFlagsBits } = require('discord.js');

const POSTABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const REQUIRED = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
  [PermissionFlagsBits.AttachFiles, 'Joindre des fichiers'],
  [PermissionFlagsBits.ReadMessageHistory, 'Voir les anciens messages'],
];

// Chaque panneau se reconnaît à ses boutons : les offres pour les tarifs,
// les boutons « view » pour les commandes.
const PANELS = {
  prix: { label: 'des tarifs', choice: 'Tarifs', setting: 'pricesChannelId', marker: 'reka:offer:' },
  commandes: { label: 'des commandes', choice: 'Commandes', setting: 'commandsChannelId', marker: 'reka:view:' },
};

function isPanel(message, kind) {
  const { marker } = PANELS[kind];
  return (
    message.author.id === message.client.user.id &&
    message.components.some((row) => row.components?.some((c) => c.customId?.startsWith(marker)))
  );
}

/** Permissions du bot qui manquent dans ce salon, en clair. */
function missingPermissions(channel, required = REQUIRED) {
  const perms = channel.permissionsFor(channel.client.user);
  return required.filter(([flag]) => !perms?.has(flag)).map(([, label]) => label);
}

/**
 * Publie un panneau dans le salon, ou met à jour celui du même type qui y est déjà.
 * Retourne { message, updated }.
 */
async function publishPanel(channel, kind, payload) {
  if (!POSTABLE.includes(channel?.type)) throw new Error("Ce salon n'accepte pas de panneau (salon textuel attendu).");
  const missing = missingPermissions(channel);
  if (missing.length) throw new Error(`Permissions manquantes dans #${channel.name} : ${missing.join(', ')}.`);

  const recent = await channel.messages.fetch({ limit: 50 });
  const existing = recent.find((message) => isPanel(message, kind));

  if (existing) {
    await existing.edit({ ...payload, attachments: [] });
    return { message: existing, updated: true };
  }
  return { message: await channel.send(payload), updated: false };
}

module.exports = { publishPanel, missingPermissions, isPanel, PANELS, POSTABLE };
