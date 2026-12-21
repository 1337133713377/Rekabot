'use strict';

// Lecture seule des paiements Stripe : /paiement, /stats et l'annonce des paiements.
// Clé conseillée : une clé restreinte (rk_…) avec « Checkout Sessions : lecture »
// et « Payment Links : lecture ».

const API = 'https://api.stripe.com/v1';
const MAX_PAGES = 10; // 1000 paiements par offre au maximum

const KEY_FORMAT = /^(sk|rk)_(live|test)_[A-Za-z0-9]+$/;

class StripeError extends Error {
  constructor(message, status, key) {
    super(message);
    this.status = status;
    // Seulement le début et la fin de la clé, jamais la clé entière.
    this.keyHint = key ? describeKey(key) : null;
    this.keyProblem = key ? keyProblem(key) : null;
  }
}

/** Nettoie la valeur de STRIPE_SECRET_KEY : espaces, retours à la ligne, guillemets, « Bearer », nom de la variable. */
function cleanKey(raw) {
  if (!raw) return undefined;
  const key = raw
    .trim()
    .replace(/^STRIPE_SECRET_KEY\s*[=:]\s*/i, '')
    .replace(/^Bearer\s+/i, '')
    .replace(/^(['"`])([\s\S]*)\1$/, '$2')
    .replace(/\s+/g, '');
  return key || undefined;
}

/** Erreur visible dans la clé elle-même, avant même de l'envoyer à Stripe ; null si elle a la bonne forme. */
function keyProblem(key) {
  if (key.startsWith('mk_')) {
    return (
      "c'est l'identifiant de la clé (mk_…), pas la clé elle-même. La clé commence par rk_live_ : " +
      "si Stripe ne l'affiche plus, crée une nouvelle clé restreinte et copie-la dès qu'elle s'affiche."
    );
  }
  if (key.startsWith('pk_')) return "c'est la clé publiable (pk_…). Il faut une clé restreinte (rk_live_…).";
  if (key.startsWith('whsec_')) return "c'est un secret de webhook (whsec_…). Il faut une clé restreinte (rk_live_…).";
  if (key.includes('…') || key.includes('...')) return 'elle est coupée (elle contient « … ») : copie-la en entier.';
  if (!KEY_FORMAT.test(key)) return 'elle doit commencer par rk_live_ et ne contenir que des lettres et des chiffres.';
  return null;
}

/** « rk_live_…abcd, 107 caractères » : de quoi comparer avec le Dashboard sans montrer la clé. */
function describeKey(key) {
  if (key.length < 24) return `${key.length} caractères`;
  return `${key.slice(0, 8)}…${key.slice(-4)}, ${key.length} caractères`;
}

let linkIdsCache = null;

async function get(key, path, params = {}) {
  const url = new URL(API + path);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  const response = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new StripeError(body.error?.message || `HTTP ${response.status}`, response.status, key);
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
  if (err.status === 401) {
    const hint = err.keyHint ? ` (${err.keyHint})` : '';
    if (err.keyProblem) return `Stripe refuse la clé STRIPE_SECRET_KEY${hint} : ${err.keyProblem}`;
    return (
      `Stripe refuse la clé STRIPE_SECRET_KEY${hint} : elle est mal copiée, supprimée ou renouvelée, ` +
      "ou limitée à des adresses IP ou des ASN qui ne sont pas ceux de l'hébergeur. " +
      'Copie-la de nouveau depuis Stripe (Développeurs, Clés API), en entier et sans guillemets, sans limite d\'IP ni d\'ASN.'
    );
  }
  if (err.status === 403) {
    return (
      'La clé Stripe ne peut pas lire les paiements : donne-lui « Checkout Sessions : lecture » et « Payment Links : lecture », ' +
      "sans limite d'adresses IP ni d'ASN."
    );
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
  cleanKey,
  keyProblem,
  describeKey,
};
