'use strict';

// Bot Discord REKA : panneau des tarifs, détail des offres, liens de paiement et tickets.
// © 2026 Regrettable et Zerka. Tous droits réservés. Voir LICENSE.

const { loadConfig, loadEnvFile, ConfigError } = require('./src/config');
const log = require('./src/log');

function check(config) {
  // Construit chaque message pour vérifier la config sans se connecter à Discord.
  const { panelMessage, offerView, aboutView, licenseView, ticketWelcome, formatPrice } = require('./src/views');
  const { commands } = require('./src/bot');
  const context = { userId: '100000000000000000', logoUrl: 'https://cdn.discordapp.com/embed/avatars/0.png' };
  const json = (payload) => {
    payload.embeds.forEach((embed) => embed.toJSON());
    (payload.components ?? []).forEach((row) => row.toJSON());
  };

  json(panelMessage(config));
  for (const offer of config.offers) {
    json(offerView(offer, config, context));
    log.info(`Offre ${offer.id} : ${offer.name}, ${formatPrice(offer.price, config)}, ${offer.paymentUrl}`);
  }
  json(aboutView(config, context));
  json(licenseView(config, context));
  json(ticketWelcome(config, { userId: context.userId, offer: config.offers[0] }));
  commands.forEach((command) => command.toJSON());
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
  require('./src/bot')
    .start(config, token)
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
