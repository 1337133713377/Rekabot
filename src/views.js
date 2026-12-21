'use strict';

const path = require('node:path');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const { ROOT } = require('./config');

const LOGO_FILE = 'logo.png';
const BANNER_FILE = 'banner.jpg';
const LOGO_PATH = path.join(ROOT, 'assets', LOGO_FILE);
const BANNER_PATH = path.join(ROOT, 'assets', BANNER_FILE);

/** Identifiants des boutons. Ils restent valables après un redémarrage du bot. */
const ID = {
  PREFIX: 'reka:',
  offer: (offerId) => `reka:offer:${offerId}`,
  about: 'reka:about',
  license: 'reka:license',
  view: (name) => `reka:view:${name}`,
  ticketOpen: (offerId) => (offerId ? `reka:ticket:open:${offerId}` : 'reka:ticket:open'),
  ticketClose: 'reka:ticket:close',
  ticketConfirm: 'reka:ticket:confirm',
};

function formatAmount(amount, config) {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: config.pricing.currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}

function formatPrice(amount, config) {
  const value = formatAmount(amount, config);
  return config.pricing.excludingTax ? `${value} HT` : value;
}

function bulletList(items) {
  return items.map((item) => `- ${item}`).join('\n');
}

/** Lien de paiement Stripe, avec l'identifiant Discord de l'acheteur si l'option est active. */
function paymentLink(offer, config, userId) {
  const url = new URL(offer.paymentUrl);
  if (config.pricing.attachDiscordId && userId) url.searchParams.set('client_reference_id', userId);
  return url.toString();
}

function baseEmbed(config, logoUrl) {
  const embed = new EmbedBuilder().setColor(config.brand.color);
  embed.setAuthor(logoUrl ? { name: config.brand.name, iconURL: logoUrl } : { name: config.brand.name });
  if (config.brand.footer) embed.setFooter({ text: config.brand.footer });
  return embed;
}

function ticketButton(config, offerId, label = 'Ouvrir un ticket', style = ButtonStyle.Primary) {
  if (!config.tickets.enabled) return null;
  return new ButtonBuilder().setCustomId(ID.ticketOpen(offerId)).setLabel(label).setStyle(style);
}

function rowsOf(buttons, perRow = 5) {
  const rows = [];
  const list = buttons.filter(Boolean);
  for (let i = 0; i < list.length; i += perRow) {
    rows.push(new ActionRowBuilder().addComponents(list.slice(i, i + perRow)));
  }
  return rows;
}

/* ------------------------------------------------------------------ panneau */

function pricesEmbed(config, logoUrl) {
  const embed = baseEmbed(config, logoUrl)
    .setTitle(config.panel.title || 'Tarifs')
    .setDescription(config.panel.description || null)
    .addFields(
      config.offers.map((offer) => {
        let price = `**${formatPrice(offer.price, config)}**`;
        if (offer.regularPrice) price += ` ~~${formatAmount(offer.regularPrice, config)}~~`;
        return { name: offer.name, value: [price, offer.summary].filter(Boolean).join('\n'), inline: true };
      }),
    );
  if (config.panel.paymentNote) embed.addFields({ name: 'Paiement', value: config.panel.paymentNote });
  return embed;
}

function pricesButtons(config) {
  const offerButtons = config.offers.map((offer) =>
    new ButtonBuilder().setCustomId(ID.offer(offer.id)).setLabel(offer.name).setStyle(ButtonStyle.Secondary),
  );
  const infoButtons = [
    new ButtonBuilder().setCustomId(ID.about).setLabel('Le logiciel REKA').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(ID.license).setLabel('Licence').setStyle(ButtonStyle.Secondary),
    ticketButton(config),
  ];
  return [...rowsOf(offerButtons), ...rowsOf(infoButtons)];
}

/** Le message du salon des prix : bannière, résumé des offres et boutons. */
function panelMessage(config) {
  const banner = new EmbedBuilder().setColor(config.brand.color).setImage(`attachment://${BANNER_FILE}`);
  return {
    embeds: [banner, pricesEmbed(config, `attachment://${LOGO_FILE}`)],
    components: pricesButtons(config),
    files: bannerAndLogo(),
  };
}

function bannerAndLogo() {
  return [new AttachmentBuilder(BANNER_PATH, { name: BANNER_FILE }), new AttachmentBuilder(LOGO_PATH, { name: LOGO_FILE })];
}

/**
 * Le panneau du salon des commandes : bannière, commandes des membres par thème, et boutons.
 * directory : [{ name, lines: [{ mention, description }] }], préparé par commands.js.
 */
function commandsPanelMessage(config, directory) {
  const banner = new EmbedBuilder().setColor(config.brand.color).setImage(`attachment://${BANNER_FILE}`);
  const main = baseEmbed(config, `attachment://${LOGO_FILE}`)
    .setTitle(config.commandsPanel.title || 'Commandes')
    .setDescription(config.commandsPanel.description || null)
    .addFields(
      directory
        .filter((group) => group.lines.length)
        .map((group) => ({ name: group.name, value: group.lines.map((line) => `${line.mention} · ${line.description}`).join('\n') })),
    );

  const view = (name, label) => new ButtonBuilder().setCustomId(ID.view(name)).setLabel(label).setStyle(ButtonStyle.Secondary);
  const first = [
    view('tarifs', 'Tarifs'),
    new ButtonBuilder().setCustomId(ID.about).setLabel('Le logiciel REKA').setStyle(ButtonStyle.Secondary),
    config.links.versionInfo ? view('version', 'Version') : null,
    config.install.steps.length ? view('installation', 'Installation') : null,
    config.engines.list.length ? view('moteurs', "Moteurs d'effets") : null,
  ];
  const second = [
    config.help.length ? view('aide', 'Aide') : null,
    new ButtonBuilder().setCustomId(ID.license).setLabel('Licence').setStyle(ButtonStyle.Secondary),
    ticketButton(config),
  ];
  return { embeds: [banner, main], components: [...rowsOf(first), ...rowsOf(second)], files: bannerAndLogo() };
}

/** Les tarifs en réponse à /tarifs, avec les mêmes boutons que le panneau. */
function pricesView(config, { logoUrl }) {
  return { embeds: [pricesEmbed(config, logoUrl)], components: pricesButtons(config) };
}

/* --------------------------------------------------------------- réponses */

/**
 * Détail d'une offre, avec son lien de paiement au nom de userId.
 * withTicket : ajoute le bouton « Ouvrir un ticket ».
 */
function offerView(offer, config, { userId, logoUrl, withTicket = true }) {
  let price = formatPrice(offer.price, config);
  if (offer.regularPrice) price += `\nau lieu de ${formatAmount(offer.regularPrice, config)}`;

  const embed = baseEmbed(config, logoUrl)
    .setTitle(offer.name)
    .setDescription(offer.description || null)
    .addFields(
      { name: 'Prix', value: price, inline: true },
      { name: 'Paiement', value: 'Unique, via Stripe', inline: true },
    );
  if (offer.includes.length) embed.addFields({ name: 'Inclus', value: bulletList(offer.includes) });

  const after = [config.afterPayment];
  if (config.pricing.attachDiscordId) {
    after.push('Ton identifiant Discord est joint au paiement pour retrouver ta commande plus facilement.');
  }
  embed.addFields({ name: 'Après le paiement', value: after.filter(Boolean).join('\n\n') });
  if (config.pricing.taxNote) embed.addFields({ name: 'Taxes', value: config.pricing.taxNote });

  const buttons = [
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setURL(paymentLink(offer, config, userId))
      .setLabel(`Payer ${formatPrice(offer.price, config)}`),
    withTicket ? ticketButton(config, offer.id, 'Ouvrir un ticket', ButtonStyle.Secondary) : null,
  ];

  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Présentation du logiciel REKA. */
function aboutView(config, { logoUrl }) {
  const { about, links } = config;
  const embed = baseEmbed(config, logoUrl)
    .setTitle(about.title || 'REKA')
    .setURL(links.website)
    .setDescription(about.description || null);
  if (about.features.length) embed.addFields({ name: 'Fonctions', value: bulletList(about.features) });
  if (about.requirements.length) embed.addFields({ name: 'Configuration requise', value: bulletList(about.requirements) });
  if (about.firstLaunch) embed.addFields({ name: 'Premier lancement', value: about.firstLaunch });
  if (about.demo) embed.addFields({ name: 'Essayer sans rien installer', value: about.demo });

  const buttons = [
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.download).setLabel('Télécharger REKA.exe'),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.documentation).setLabel('Documentation'),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.github).setLabel('GitHub'),
  ];
  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Résumé de la licence de REKA. */
function licenseView(config, { logoUrl }) {
  const { license, links } = config;
  const embed = baseEmbed(config, logoUrl).setTitle('Licence').setDescription(license.summary || null);
  if (license.allowed.length) embed.addFields({ name: 'Autorisé', value: bulletList(license.allowed) });
  if (license.forbidden.length) {
    embed.addFields({ name: 'Interdit sans accord écrit des auteurs', value: bulletList(license.forbidden) });
  }
  if (license.contact) embed.addFields({ name: "Demande d'autorisation", value: license.contact });

  const buttons = [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.license).setLabel('Lire la licence complète')];
  if (links.issues) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.issues).setLabel('Ouvrir une issue'));
  }
  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Réponses aux problèmes courants : un sujet, ou tous. */
function helpView(config, { topicId, logoUrl }) {
  const topics = topicId ? config.help.filter((topic) => topic.id === topicId) : config.help;
  const embed = baseEmbed(config, logoUrl).setTitle(topics.length === 1 ? topics[0].title : 'Aide REKA');
  if (topics.length === 1) embed.setDescription(topics[0].answer);
  else embed.addFields(topics.map((topic) => ({ name: topic.title, value: topic.answer })));

  const buttons = [
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(config.links.documentation).setLabel('Documentation complète'),
  ];
  if (config.links.issues) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(config.links.issues).setLabel('Signaler un problème'));
  }
  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Résultat de /paiement. */
function paymentsView(config, { userId, email, results, missingOffers, logoUrl }) {
  const who = [userId && `Membre : <@${userId}>`, email && `E-mail : ${email}`].filter(Boolean).join('\n');
  const embed = baseEmbed(config, logoUrl).setTitle('Paiements Stripe');

  if (results.length === 0) {
    embed.setDescription(
      `${who}\n\nAucun paiement trouvé. Si l'acheteur a payé sans passer par le bot, relance avec l'option email ` +
        "et l'adresse utilisée au paiement.",
    );
  } else {
    const lines = results.slice(0, 15).map((payment) => {
      const amount = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: payment.currency.toUpperCase() })
        .format(payment.amount / 100);
      const by = payment.matchedBy === 'discord' ? 'trouvé par identifiant Discord' : 'trouvé par e-mail';
      return `**${payment.offer.name}** · ${amount} TTC · <t:${payment.created}:D>\n${payment.email ?? 'e-mail inconnu'} · ${by}`;
    });
    if (results.length > 15) lines.push(`Et ${results.length - 15} autres.`);
    embed.setDescription(`${who}\n\n${lines.join('\n\n')}`);
  }
  if (missingOffers.length) {
    embed.addFields({
      name: 'Non vérifié',
      value: `Lien introuvable dans ce compte Stripe : ${missingOffers.map((offer) => offer.name).join(', ')}.`,
    });
  }
  return { embeds: [embed] };
}

/** Annonce d'un paiement Stripe réussi, dans le salon des paiements. */
function paymentAnnouncement(config, { offerName, amount, tax, currency, memberId, name, email, ticketId, dashboardUrl, logoUrl }) {
  const money = (cents) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
  const embed = baseEmbed(config, logoUrl)
    .setTitle('Paiement reçu')
    .addFields(
      { name: 'Offre', value: offerName.slice(0, 1024), inline: true },
      { name: 'Montant', value: tax > 0 ? `${money(amount)} TTC\ndont TVA ${money(tax)}` : `${money(amount)} TTC`, inline: true },
      { name: 'Membre', value: memberId ? `<@${memberId}>` : 'Non relié : lien ouvert hors du bot', inline: true },
      { name: 'Acheteur', value: [name, email].filter(Boolean).join('\n').slice(0, 1024) || 'Non communiqué' },
    );
  if (ticketId) embed.addFields({ name: 'Ticket', value: `<#${ticketId}>` });

  const components = dashboardUrl
    ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Voir dans Stripe').setURL(dashboardUrl))]
    : [];
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

/** Premier message d'un ticket. */
function ticketWelcome(config, { userId, offer, logoUrl }) {
  const embed = baseEmbed(config, logoUrl).setTitle('Ticket ouvert').setDescription(config.tickets.welcome || null);
  if (offer) embed.addFields({ name: 'Offre concernée', value: `${offer.name} · ${formatPrice(offer.price, config)}` });

  const mentions = [`<@${userId}>`, ...config.tickets.staffRoleIds.map((id) => `<@&${id}>`)];
  return {
    content: mentions.join(' '),
    allowedMentions: { users: [userId], roles: config.tickets.staffRoleIds },
    embeds: [embed],
    components: rowsOf([
      new ButtonBuilder().setCustomId(ID.ticketClose).setLabel('Fermer le ticket').setStyle(ButtonStyle.Danger),
    ]),
  };
}

function ticketConfirmView() {
  return {
    content: 'Fermer ce ticket ? Le salon et son historique seront supprimés.',
    components: rowsOf([
      new ButtonBuilder().setCustomId(ID.ticketConfirm).setLabel('Confirmer la fermeture').setStyle(ButtonStyle.Danger),
    ]),
  };
}

/** Dernière version de REKA, lue dans le version.json publié avec chaque build. */
function versionView(config, { info, logoUrl }) {
  const { links } = config;
  const embed = baseEmbed(config, logoUrl);
  const download = typeof info?.url === 'string' && info.url.startsWith('https://github.com/') ? info.url : links.download;

  if (!info) {
    embed.setTitle('Version de REKA').setDescription("Impossible de lire la dernière version pour le moment. Le lien de téléchargement donne toujours la plus récente.");
  } else {
    const published = Date.parse(info.published);
    embed
      .setTitle(`REKA ${info.version}`)
      .setDescription('REKA se met à jour toute seule : quand une version est prête, une pastille « Mise à jour » apparaît dans le Master.')
      .addFields({ name: 'Version', value: `${info.version}${info.build ? ` (build ${info.build})` : ''}`, inline: true });
    if (!Number.isNaN(published)) embed.addFields({ name: 'Publiée', value: `<t:${Math.floor(published / 1000)}:D>`, inline: true });
    if (Number.isFinite(info.size)) {
      const size = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(info.size / 1048576);
      embed.addFields({ name: 'Taille', value: `${size} Mo`, inline: true });
    }
    if (/^[0-9a-f]{64}$/i.test(info.sha256 ?? '')) {
      embed.addFields({ name: 'Empreinte SHA-256 de REKA.exe', value: `\`${info.sha256}\`` });
    }
  }

  const buttons = [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(download).setLabel('Télécharger REKA.exe')];
  if (links.changelog) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.changelog).setLabel('Nouveautés'));
  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Installation de REKA, en étapes. */
function installView(config, { logoUrl }) {
  const { install, links } = config;
  const embed = baseEmbed(config, logoUrl)
    .setTitle('Installer REKA')
    .addFields(install.steps.map((step, index) => ({ name: `${index + 1}. ${step.title}`, value: step.text })));
  if (install.notes.length) embed.addFields({ name: 'Bon à savoir', value: bulletList(install.notes) });

  const buttons = [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links.download).setLabel('Télécharger REKA.exe')];
  for (const [key, label] of [['voicemeeterPotato', 'Voicemeeter Potato'], ['voicemeeterBanana', 'Voicemeeter Banana'], ['reaper', 'REAPER']]) {
    if (links[key]) buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(links[key]).setLabel(label));
  }
  return { embeds: [embed], components: rowsOf(buttons) };
}

/** Les moteurs d'effets et ce que REKA pilote avec chacun. */
function enginesView(config, { logoUrl }) {
  const { engines } = config;
  const embed = baseEmbed(config, logoUrl)
    .setTitle("Moteurs d'effets")
    .setDescription(engines.intro || null)
    .addFields(
      engines.list.map((engine) => ({
        name: engine.name,
        value: engine.latency ? `${engine.controls}\nDélai ajouté à la voix : ${engine.latency}` : engine.controls,
      })),
    );
  if (engines.note) embed.addFields({ name: 'Changer de moteur', value: engines.note });
  return { embeds: [embed] };
}

/** Résultat de /stats. sales est null si Stripe n'est pas configuré. */
function statsView(config, { periodLabel, openTickets, sales, missingOffers = [], logoUrl }) {
  const embed = baseEmbed(config, logoUrl).setTitle('Statistiques').setDescription(`Période : ${periodLabel}`);
  if (openTickets !== null) embed.addFields({ name: 'Tickets ouverts', value: String(openTickets) });

  if (!sales) {
    embed.addFields({ name: 'Ventes', value: 'Ajoute une clé Stripe (STRIPE_SECRET_KEY) pour voir les ventes.' });
    return { embeds: [embed] };
  }
  const money = (cents, currency) =>
    new Intl.NumberFormat('fr-FR', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100);
  const plural = (count) => `${count} vente${count > 1 ? 's' : ''}`;
  let count = 0;
  let total = 0;
  let currency = config.pricing.currency;
  for (const { offer, count: n, total: amount, currency: cur } of sales) {
    count += n;
    total += amount;
    if (cur) currency = cur;
    embed.addFields({ name: offer.name, value: `${plural(n)}\n${money(amount, cur || currency)} TTC`, inline: true });
  }
  embed.addFields({ name: 'Total', value: `${plural(count)} · ${money(total, currency)} TTC` });
  if (missingOffers.length) {
    embed.addFields({ name: 'Non compté', value: `Lien introuvable dans ce compte Stripe : ${missingOffers.map((o) => o.name).join(', ')}.` });
  }
  return { embeds: [embed] };
}

/** Résultat de /diagnostic : une ligne par vérification. */
function diagnosticView(config, { checks, logoUrl }) {
  const problems = checks.filter((check) => check.status === 'error').length;
  const embed = baseEmbed(config, logoUrl)
    .setTitle('Diagnostic')
    .setDescription(problems ? `${problems} point${problems > 1 ? 's' : ''} à corriger.` : 'Tout est en ordre.')
    .addFields(
      checks.map((check) => ({
        name: check.name,
        value: `${{ ok: 'OK', warn: 'À noter', error: 'À corriger', off: 'Non configuré' }[check.status]} · ${check.detail}`,
      })),
    );
  return { embeds: [embed] };
}

/** Annonce publiée par /annonce. */
function announcementEmbed(config, { title, message, imageUrl, logoUrl }) {
  const embed = baseEmbed(config, logoUrl).setTitle(title).setDescription(message);
  if (imageUrl) embed.setImage(imageUrl);
  return embed;
}

module.exports = {
  ID,
  LOGO_PATH,
  formatPrice,
  panelMessage,
  commandsPanelMessage,
  pricesView,
  offerView,
  helpView,
  paymentsView,
  paymentAnnouncement,
  versionView,
  installView,
  enginesView,
  statsView,
  diagnosticView,
  announcementEmbed,
  aboutView,
  licenseView,
  ticketWelcome,
  ticketConfirmView,
};
