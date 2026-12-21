'use strict';

// Bot Discord REKA : panneau des tarifs, détail des offres, liens de paiement et tickets.
// © 2026 Regrettable et Zerka. Tous droits réservés. Voir LICENSE.

const { loadConfig, loadEnvFile, ConfigError } = require('./src/config');
const { cleanKey, keyProblem, describeKey } = require('./src/stripe');
const log = require('./src/log');

function check(config) {
  // Construit chaque message et chaque commande pour vérifier la config sans se connecter à Discord.
  const views = require('./src/views');
  const { buildCommands, commandsDirectory, infoView } = require('./src/commands');
  const context = { userId: '100000000000000000', logoUrl: 'https://cdn.discordapp.com/embed/avatars/0.png' };
  const json = (payload) => {
    payload.embeds.forEach((embed) => embed.toJSON());
    (payload.components ?? []).forEach((row) => row.toJSON());
  };

  json(views.panelMessage(config));
  json(views.commandsPanelMessage(config, commandsDirectory(config, null)));
  json(views.pricesView(config, context));
  for (const offer of config.offers) {
    json(views.offerView(offer, config, context));
    json(views.offerView(offer, config, { ...context, withTicket: false }));
    log.info(`Offre ${offer.id} : ${offer.name}, ${views.formatPrice(offer.price, config)}, ${offer.paymentUrl}`);
  }
  json(views.aboutView(config, context));
  json(views.licenseView(config, context));
  json(views.helpView(config, context));
  config.help.forEach((topic) => json(views.helpView(config, { ...context, topicId: topic.id })));
  json(views.ticketWelcome(config, { userId: context.userId, offer: config.offers[0] }));
  json(views.paymentsView(config, { userId: context.userId, results: [], missingOffers: [], ...context }));
  json(views.versionView(config, { ...context, info: null }));
  json(views.versionView(config, { ...context, info: { version: '1.0.0', build: 1, size: 1048576, sha256: 'a'.repeat(64), published: '2026-01-01T00:00:00Z' } }));
  json(views.installView(config, context));
  json(views.enginesView(config, context));
  json(views.statsView(config, { ...context, periodLabel: 'test', openTickets: 0, sales: config.offers.map((offer) => ({ offer, count: 1, total: 1000, currency: 'eur' })) }));
  json(views.statsView(config, { ...context, periodLabel: 'test', openTickets: 0, sales: null }));
  json(views.diagnosticView(config, { ...context, checks: [{ name: 'Test', status: 'ok', detail: 'ok' }] }));
  json(views.paymentAnnouncement(config, { ...context, offerName: config.offers[0].name, amount: 1200, tax: 200, currency: 'eur', memberId: context.userId, name: 'Nom', email: 'a@b.fr', ticketId: context.userId, dashboardUrl: 'https://dashboard.stripe.com/payments/pi_1' }));
  json(views.paymentAnnouncement(config, { ...context, offerName: 'Autre', amount: 1000, tax: 0, currency: 'eur', memberId: null, name: null, email: null, ticketId: null, dashboardUrl: null }));
  views.announcementEmbed(config, { ...context, title: 'Titre', message: 'Message', imageUrl: null }).toJSON();
  const commands = buildCommands(config, { stripeEnabled: true });
  commands.forEach((command) => command.toJSON());
  log.info(`Commandes : ${commands.map((command) => `/${command.name}`).join(' ')}`);
  log.info('Configuration valide.');
}

function main() {
  loadEnvFile();
  const config = loadConfig();

  if (process.argv.includes('--check')) return check(config);

  const token = process.env.DISCORD_TOKEN?.trim();
  if (!token) {
    log.error('DISCORD_TOKEN est vide. Sur bot-hosting.net : onglet Environment, variable DISCORD_TOKEN (secrète).');
    process.exit(1);
  }
  const stripeKey = cleanKey(process.env.STRIPE_SECRET_KEY);
  if (stripeKey) {
    // Début et fin seulement : de quoi comparer avec la clé affichée dans Stripe.
    log.info(`Clé Stripe lue : ${describeKey(stripeKey)}.`);
    const problem = keyProblem(stripeKey);
    if (problem) log.error(`STRIPE_SECRET_KEY n'est pas utilisable : ${problem}`);
    else if (stripeKey.includes('_test_')) log.warn('STRIPE_SECRET_KEY est une clé de test : elle ne voit pas les vrais paiements. Prends une clé live (rk_live_…).');
  }
  require('./src/bot')
    .start(config, { token, stripeKey })
    .catch((err) => {
      log.error(err.code === 'TokenInvalid' ? 'DISCORD_TOKEN est invalide.' : `Démarrage impossible : ${err.message}`);
      process.exit(1);
    });
}

process.on('unhandledRejection', (err) => log.error(`Erreur non gérée : ${err?.stack || err}`));

try {
  main();
} catch (err) {
  log.error(err instanceof ConfigError ? err.message : err.stack || String(err));
  process.exit(1);
}
