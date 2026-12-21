'use strict';

// Lecture seule des paiements Stripe : /paiement, /stats et l'annonce des paiements.
// Clé conseillée : une clé restreinte (rk_…) avec « Checkout Sessions : lecture »
// et « Payment Links : lecture ».

const API = 'https://api.stripe.com/v1';
const MAX_PAGES = 10; // 1000 paiements par offre au maximum

class StripeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

let linkIdsCache = null;

async function get(key, path, params = {}) {
  const url = new URL(API + path);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new StripeError(body.error?.message || `HTTP ${response.status}`, response.status);
  return body;
}

/** Parcourt toutes les pages d'une liste Stripe. */
async function* listAll(key, path, params) {
  let startingAfter;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const list = await get(key, path, { ...params, limit: 100, starting_after: startingAfter });
    yield* list.data;
    if (!list.has_more || list.data.length === 0) return;
    startingAfter = list.data[list.data.length - 1].id;
  }
}

function sameUrl(a, b) {
  const clean = (value) => value.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return clean(a) === clean(b);
}

/** Identifiant Stripe (plink_…) du lien de paiement de chaque offre. */
async function offerLinkIds(config, key) {
  if (linkIdsCache) return linkIdsCache;
  const ids = new Map();
  for await (const link of listAll(key, '/payment_links', {})) {
    const offer = config.offers.find((candidate) => sameUrl(candidate.paymentUrl, link.url));
    if (offer) ids.set(offer.id, link.id);
  }
  linkIdsCache = ids;
  return ids;
}

/** Offre de config.json vendue par un lien de paiement (plink_…), ou null. */
async function offerForLink(config, key, linkId) {
  if (!linkId) return null;
  const ids = await offerLinkIds(config, key);
  const offerId = [...ids].find(([, id]) => id === linkId)?.[0];
  return config.offers.find((offer) => offer.id === offerId) ?? null;
}

/** Sessions de paiement terminées créées depuis `since` (secondes Unix), de la plus ancienne à la plus récente. */
async function completedSessions(key, since) {
  const sessions = [];
  for await (const session of listAll(key, '/checkout/sessions', { status: 'complete', 'created[gte]': since })) {
    sessions.push(session);
  }
  return sessions.reverse();
}

/** Articles achetés dans une session, en texte. */
async function sessionItems(key, sessionId) {
  const list = await get(key, `/checkout/sessions/${encodeURIComponent(sessionId)}/line_items`, { limit: 10 });
  return list.data.map((item) => (item.quantity > 1 ? `${item.quantity} x ${item.description}` : item.description)).join(', ');
}

/**
 * Paiements réussis d'un membre, retrouvés par identifiant Discord
 * (client_reference_id) ou par adresse e-mail.
 */
async function findPayments(config, key, { userId, email }) {
  const ids = await offerLinkIds(config, key);
  const wantedEmail = email?.trim().toLowerCase();
  const results = [];

  for (const offer of config.offers) {
    const linkId = ids.get(offer.id);
    if (!linkId) continue;
    for await (const session of listAll(key, '/checkout/sessions', { payment_link: linkId, status: 'complete' })) {
      if (session.payment_status === 'unpaid') continue;
      const byDiscord = Boolean(userId) && session.client_reference_id === userId;
      const byEmail = Boolean(wantedEmail) && session.customer_details?.email?.toLowerCase() === wantedEmail;
      if (!byDiscord && !byEmail) continue;
      results.push({
        offer,
        amount: session.amount_total,
        currency: session.currency,
        created: session.created,
        email: session.customer_details?.email,
        matchedBy: byDiscord ? 'discord' : 'email',
      });
    }
  }

  results.sort((a, b) => b.created - a.created);
  return { results, missingOffers: config.offers.filter((offer) => !ids.has(offer.id)) };
}

/** Ventes réussies par offre depuis `since` (secondes Unix), ou depuis le début. */
async function salesStats(config, key, since) {
  const ids = await offerLinkIds(config, key);
  const sales = [];
  for (const offer of config.offers) {
    const linkId = ids.get(offer.id);
    if (!linkId) continue;
    const entry = { offer, count: 0, total: 0, currency: null };
    const params = { payment_link: linkId, status: 'complete', 'created[gte]': since };
    for await (const session of listAll(key, '/checkout/sessions', params)) {
      if (session.payment_status === 'unpaid') continue;
      entry.count += 1;
      entry.total += session.amount_total ?? 0;
      entry.currency = session.currency;
    }
    sales.push(entry);
  }
  return { sales, missingOffers: config.offers.filter((offer) => !ids.has(offer.id)) };
}

/** Vérifie la clé : retourne le nombre d'offres reliées à un lien de ce compte Stripe. */
async function checkKey(config, key) {
  await get(key, '/payment_links', { limit: 1 });
  linkIdsCache = null;
  const ids = await offerLinkIds(config, key);
  return { linked: ids.size, missingOffers: config.offers.filter((offer) => !ids.has(offer.id)) };
}

function explainStripeError(err) {
  if (err.status === 401) return 'La clé Stripe (STRIPE_SECRET_KEY) est invalide.';
  if (err.status === 403) {
    return 'La clé Stripe ne peut pas lire les paiements : donne-lui « Checkout Sessions : lecture » et « Payment Links : lecture ».';
  }
  return `Stripe ne répond pas correctement : ${err.message}`;
}

module.exports = {
  findPayments,
  salesStats,
  checkKey,
  offerForLink,
  completedSessions,
  sessionItems,
  StripeError,
  explainStripeError,
};
