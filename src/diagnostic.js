'use strict';

// /diagnostic : vérifie sur le serveur ce que la config demande au bot.

const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { missingPermissions, isPanel, PANELS } = require('./panel');
const { ticketOwner } = require('./tickets');
const { checkKey, explainStripeError, StripeError } = require('./stripe');
const { paymentsStatus, PAYMENT_PERMISSIONS } = require('./payments');
const { findSupportRole, roleProblem, supportStatus } = require('./support');

const TICKET_PERMISSIONS = [
  [PermissionFlagsBits.ViewChannel, 'Voir les salons'],
  [PermissionFlagsBits.ManageChannels, 'Gérer les salons'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
  [PermissionFlagsBits.AttachFiles, 'Joindre des fichiers'],
  [PermissionFlagsBits.ReadMessageHistory, 'Voir les anciens messages'],
];

function missing(permissions, list) {
  return list.filter(([flag]) => !permissions?.has(flag)).map(([, label]) => label);
}

async function panelCheck(client, config, kind) {
  const { setting, choice } = PANELS[kind];
  const channelId = config[setting];
  if (!channelId) {
    return { status: 'off', detail: `${setting} est vide : le panneau se publie avec /panneau type:${choice}.` };
  }
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) return { status: 'error', detail: `Salon ${channelId} introuvable, ou invisible pour le bot (${setting}).` };
  const lacking = missingPermissions(channel);
  if (lacking.length) return { status: 'error', detail: `${channel} : permissions manquantes, ${lacking.join(', ')}.` };
  const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  const panel = recent?.find((message) => isPanel(message, kind));
  return panel
    ? { status: 'ok', detail: `Panneau en place dans ${channel}.` }
    : { status: 'warn', detail: `Aucun panneau dans ${channel} : redémarre le bot ou lance /panneau type:${choice}.` };
}

function ticketsCheck(guild, me, config) {
  if (!config.tickets.enabled) return { status: 'off', detail: 'Tickets désactivés (tickets.enabled).' };
  const open = guild.channels.cache.filter((channel) => ticketOwner(channel)).size;
  const openText = `${open} ticket${open > 1 ? 's' : ''} ouvert${open > 1 ? 's' : ''}.`;
  if (!config.tickets.categoryId) {
    const lacking = missing(me.permissions, TICKET_PERMISSIONS);
    if (lacking.length) return { status: 'error', detail: `Permissions manquantes sur le serveur : ${lacking.join(', ')}.` };
    return { status: 'warn', detail: `Sans catégorie (tickets.categoryId) : les tickets sont créés en haut du serveur. ${openText}` };
  }
  const category = guild.channels.cache.get(config.tickets.categoryId);
  if (category?.type !== ChannelType.GuildCategory) {
    return { status: 'error', detail: `Catégorie ${config.tickets.categoryId} introuvable (tickets.categoryId).` };
  }
  const lacking = missing(category.permissionsFor(me), TICKET_PERMISSIONS);
  if (lacking.length) return { status: 'error', detail: `Catégorie « ${category.name} » : permissions manquantes, ${lacking.join(', ')}.` };
  return { status: 'ok', detail: `Catégorie « ${category.name} ». ${openText}` };
}

function staffCheck(guild, config) {
  const ids = config.tickets.staffRoleIds;
  if (ids.length === 0) {
    return { status: 'warn', detail: 'Aucun rôle (tickets.staffRoleIds) : seuls les modérateurs voient les tickets.' };
  }
  const found = ids.map((id) => guild.roles.cache.get(id)).filter(Boolean);
  const unknown = ids.filter((id) => !guild.roles.cache.has(id));
  if (unknown.length) return { status: 'error', detail: `Rôle introuvable : ${unknown.join(', ')}.` };
  return { status: 'ok', detail: found.map((role) => `${role}`).join(', ') };
}

function clientRoleCheck(guild, config) {
  if (!config.clientRoleId) return { status: 'off', detail: 'clientRoleId est vide : /client est désactivée.' };
  const role = guild.roles.cache.get(config.clientRoleId);
  if (!role) return { status: 'error', detail: `Rôle ${config.clientRoleId} introuvable (clientRoleId).` };
  const problem = roleProblem(guild, role);
  return problem ? { status: 'error', detail: problem } : { status: 'ok', detail: `${role}` };
}

function supportRoleCheck(guild, config) {
  if (!config.supportRole) return { status: 'off', detail: 'supportRole est vide : le tag du serveur ne donne pas de rôle.' };
  const { role, problem } = findSupportRole(guild, config);
  const { lastSync, lastError, count } = supportStatus();
  if (problem || lastError) return { status: 'error', detail: problem ?? lastError };
  if (!lastSync) return { status: 'ok', detail: `${role}, première lecture des membres en cours.` };
  return { status: 'ok', detail: `${role} : ${count} membre${count > 1 ? 's' : ''} avec le tag du serveur.` };
}

async function stripeCheck(config, stripeKey) {
  if (!stripeKey) return { status: 'off', detail: 'Pas de clé STRIPE_SECRET_KEY : /paiement et les ventes de /stats sont désactivés.' };
  try {
    const { linked, missingOffers } = await checkKey(config, stripeKey);
    if (missingOffers.length) {
      return { status: 'warn', detail: `Clé valide. Lien introuvable dans ce compte : ${missingOffers.map((o) => o.name).join(', ')}.` };
    }
    return { status: 'ok', detail: `Clé valide, ${linked} offre${linked > 1 ? 's' : ''} reliée${linked > 1 ? 's' : ''}.` };
  } catch (err) {
    if (err instanceof StripeError) return { status: 'error', detail: explainStripeError(err) };
    return { status: 'error', detail: `Stripe injoignable : ${err.message}` };
  }
}

async function paymentsCheck(client, config, stripeKey) {
  if (!config.paymentsChannelId) return { status: 'off', detail: 'paymentsChannelId est vide : les paiements ne sont pas annoncés.' };
  if (!stripeKey) return { status: 'error', detail: 'Pas de clé STRIPE_SECRET_KEY : le bot ne peut pas voir les paiements.' };
  const channel = await client.channels.fetch(config.paymentsChannelId).catch(() => null);
  if (!channel) return { status: 'error', detail: `Salon ${config.paymentsChannelId} introuvable, ou invisible pour le bot (paymentsChannelId).` };
  const lacking = missingPermissions(channel, PAYMENT_PERMISSIONS);
  if (lacking.length) return { status: 'error', detail: `${channel} : permissions manquantes, ${lacking.join(', ')}.` };
  const { lastCheck, lastError } = paymentsStatus();
  if (lastError) return { status: 'error', detail: lastError };
  if (channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
    return {
      status: 'warn',
      detail: `${channel} est visible par tous les membres, et les annonces montrent le nom et l'e-mail des acheteurs : réserve ce salon à l'équipe.`,
    };
  }
  const checked = lastCheck ? `Stripe relu <t:${Math.floor(lastCheck / 1000)}:R>` : 'première lecture de Stripe en cours';
  return { status: 'ok', detail: `Annonces dans ${channel}, ${checked}.` };
}

async function runDiagnostic(interaction, config, { stripeKey }) {
  const { client, guild } = interaction;
  const me = guild.members.me ?? (await guild.members.fetchMe());
  const since = Math.floor(client.readyTimestamp / 1000);
  return [
    { name: 'Connexion', status: 'ok', detail: `Latence ${client.ws.ping} ms, en ligne depuis <t:${since}:R>.` },
    { name: 'Salon des prix', ...(await panelCheck(client, config, 'prix')) },
    { name: 'Salon des commandes', ...(await panelCheck(client, config, 'commandes')) },
    { name: 'Tickets', ...ticketsCheck(guild, me, config) },
    { name: 'Équipe', ...staffCheck(guild, config) },
    { name: 'Rôle client', ...clientRoleCheck(guild, config) },
    { name: 'Rôle de soutien', ...supportRoleCheck(guild, config) },
    { name: 'Stripe', ...(await stripeCheck(config, stripeKey)) },
    { name: 'Annonce des paiements', ...(await paymentsCheck(client, config, stripeKey)) },
  ];
}

module.exports = { runDiagnostic };
