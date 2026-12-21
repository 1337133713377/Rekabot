'use strict';

// Annonce dans un salon chaque paiement Stripe réussi.
//
// Le bot relit Stripe toutes les 20 secondes : pas besoin de webhook ni
// d'adresse publique, que bot-hosting.net ne fournit pas.
// Une page de paiement Stripe expire 24 h après son ouverture : un paiement
// réussi appartient donc toujours à une session des dernières 24 heures. Le bot
// relit ces sessions et annonce celles qu'il n'a pas encore annoncées.
// data/paiements.json garde la liste des sessions annoncées : rien n'est
// annoncé deux fois, et les paiements faits pendant un arrêt du bot sont
// annoncés au redémarrage.

const fs = require('node:fs');
const path = require('node:path');
const { PermissionFlagsBits } = require('discord.js');
const { ROOT } = require('./config');
const { completedSessions, sessionItems, offerForLink, explainStripeError, StripeError } = require('./stripe');
const { missingPermissions } = require('./panel');
const { paymentAnnouncement } = require('./views');
const { ticketOwner } = require('./tickets');
const log = require('./log');

const INTERVAL = 20 * 1000;
const WINDOW = 25 * 3600; // 24 h de validité d'une session, plus une marge
const MAX_CATCH_UP = 30 * 24 * 3600;
const STATE_FILE = path.join(ROOT, 'data', 'paiements.json');
const SNOWFLAKE = /^\d{17,20}$/;

const PAYMENT_PERMISSIONS = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
];

// Lu par /diagnostic.
const status = { lastCheck: null, lastError: null };

function readState(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof state.lastCheck === 'number' && state.announced && typeof state.announced === 'object') return state;
    throw new Error('format inattendu');
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn(`${path.relative(ROOT, file)} illisible (${err.message}) : il est recréé.`);
    return null;
  }
}

function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
  fs.renameSync(`${file}.tmp`, file);
}

function isPaid(session) {
  return session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
}

function dashboardUrl(session) {
  const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  return intent ? `https://dashboard.stripe.com/${session.livemode ? '' : 'test/'}payments/${intent}` : null;
}

async function offerName(session, config, key) {
  const offer = await offerForLink(config, key, session.payment_link);
  if (offer) return offer.name;
  return (await sessionItems(key, session.id).catch(() => '')) || 'Paiement Stripe';
}

function explain(err, config) {
  if (err instanceof StripeError) return explainStripeError(err);
  if (err.code === 10003) return `Salon ${config.paymentsChannelId} introuvable (paymentsChannelId).`;
  if (err.code === 50001 || err.code === 50013) {
    return `Le bot ne peut pas écrire dans le salon des paiements : donne-lui ${PAYMENT_PERMISSIONS.map(([, label]) => `« ${label} »`).join(', ')}.`;
  }
  return err.message;
}

async function paymentsChannel(client, config) {
  const channel = await client.channels.fetch(config.paymentsChannelId);
  if (!channel?.isTextBased?.()) throw new Error("Le salon des paiements n'est pas un salon textuel (paymentsChannelId).");
  const lacking = missingPermissions(channel, PAYMENT_PERMISSIONS);
  if (lacking.length) throw new Error(`Permissions manquantes dans #${channel.name} : ${lacking.join(', ')}.`);
  return channel;
}

/**
 * Surveille les paiements. start() lance la vérification toutes les 20 secondes ;
 * check() fait une seule vérification.
 */
function watchPayments(client, config, key, { stateFile = STATE_FILE, interval = INTERVAL, logoUrl = () => null } = {}) {
  let state = readState(stateFile);
  let timer = null;

  async function announce(channel, session) {
    const memberId = SNOWFLAKE.test(session.client_reference_id ?? '') ? session.client_reference_id : null;
    const ticket = memberId ? channel.guild?.channels.cache.find((candidate) => ticketOwner(candidate) === memberId) : null;
    await channel.send(
      paymentAnnouncement(config, {
        offerName: await offerName(session, config, key),
        amount: session.amount_total ?? 0,
        tax: session.total_details?.amount_tax ?? 0,
        currency: session.currency || config.pricing.currency,
        memberId,
        name: session.customer_details?.name,
        email: session.customer_details?.email,
        ticketId: ticket?.id,
        dashboardUrl: dashboardUrl(session),
        logoUrl: logoUrl(),
      }),
    );
  }

  /** Une vérification. Retourne le nombre de paiements annoncés. */
  async function check() {
    const now = Math.floor(Date.now() / 1000);

    if (!state) {
      // Premier démarrage : les paiements déjà faits ne sont pas annoncés.
      const sessions = await completedSessions(key, now - WINDOW);
      state = { lastCheck: now, announced: Object.fromEntries(sessions.map((session) => [session.id, session.created])) };
      writeState(stateFile, state);
      return 0;
    }

    const since = Math.max(Math.min(state.lastCheck, now) - WINDOW, now - MAX_CATCH_UP);
    const fresh = (await completedSessions(key, since)).filter((session) => isPaid(session) && !(session.id in state.announced));
    if (fresh.length) {
      const channel = await paymentsChannel(client, config);
      for (const session of fresh) {
        await announce(channel, session);
        state.announced[session.id] = session.created;
        writeState(stateFile, state);
        log.info(`Paiement annoncé dans #${channel.name} (${session.id}).`);
      }
    }

    state.lastCheck = now;
    for (const [id, created] of Object.entries(state.announced)) {
      if (created < now - WINDOW) delete state.announced[id];
    }
    writeState(stateFile, state);
    return fresh.length;
  }

  async function tick() {
    try {
      await check();
      if (status.lastError) log.info('Annonce des paiements rétablie.');
      else if (!status.lastCheck) log.info(`Annonce des paiements active : Stripe est relu toutes les ${interval / 1000} s.`);
      status.lastError = null;
      status.lastCheck = Date.now();
    } catch (err) {
      const message = explain(err, config);
      if (message !== status.lastError) log.error(`Annonce des paiements : ${message}`);
      status.lastError = message;
    }
    timer = setTimeout(tick, interval);
  }

  return {
    check,
    start: () => tick(),
    stop: () => clearTimeout(timer),
  };
}

/** Lance l'annonce des paiements si paymentsChannelId et la clé Stripe sont renseignés. */
function startPaymentWatch(client, config, key, options) {
  if (!config.paymentsChannelId) return null;
  if (!key) {
    log.warn('paymentsChannelId est rempli, mais sans clé STRIPE_SECRET_KEY : les paiements ne seront pas annoncés.');
    return null;
  }
  const watcher = watchPayments(client, config, key, options);
  watcher.start();
  return watcher;
}

function paymentsStatus() {
  return { ...status };
}

module.exports = { watchPayments, startPaymentWatch, paymentsStatus, PAYMENT_PERMISSIONS };
