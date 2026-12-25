'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config.json');

const SNOWFLAKE = /^\d{17,20}$/;
const OFFER_ID = /^[a-z0-9-]{1,40}$/;

/** Un texte du fichier de config : une chaîne, ou une liste de lignes. */
function text(value) {
  return Array.isArray(value) ? value.join('\n') : String(value ?? '');
}

/**
 * Charge les variables d'un fichier .env s'il existe (usage local).
 * Sur bot-hosting.net, le jeton se met dans l'onglet Environment.
 * Une variable déjà définie n'est jamais remplacée.
 */
function loadEnvFile() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

class ConfigError extends Error {}

function fail(message) {
  throw new ConfigError(`config.json : ${message}`);
}

function checkUrl(value, where) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`${where} n'est pas une adresse valide.`);
  }
  if (url.protocol !== 'https:') fail(`${where} doit commencer par https://`);
  return url.toString();
}

function checkId(value, where) {
  if (value === '' || value === undefined || value === null) return '';
  if (!SNOWFLAKE.test(String(value))) fail(`${where} doit être un identifiant Discord (17 à 20 chiffres).`);
  return String(value);
}

/** Un rôle : son identifiant ou son nom. */
function checkRole(value, where) {
  const role = String(value ?? '').trim();
  return /^\d+$/.test(role) ? checkId(role, where) : role;
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) fail('fichier introuvable.');

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (err) {
    fail(`JSON invalide (${err.message}).`);
  }

  const color = String(raw.brand?.color ?? '');
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) fail('brand.color doit être une couleur hexadécimale, par exemple "#C9A54C".');

  const links = {};
  for (const [key, value] of Object.entries(raw.links ?? {})) links[key] = checkUrl(value, `links.${key}`);
  for (const key of ['website', 'documentation', 'github', 'download', 'license']) {
    if (!links[key]) fail(`links.${key} est obligatoire.`);
  }

  if (!Array.isArray(raw.offers) || raw.offers.length === 0) fail('offers doit contenir au moins une offre.');
  if (raw.offers.length > 15) fail('15 offres au maximum.');
  const seen = new Set();
  const offers = raw.offers.map((offer, index) => {
    const where = `offers[${index}]`;
    if (!OFFER_ID.test(offer.id ?? '')) fail(`${where}.id : lettres minuscules, chiffres et tirets uniquement.`);
    if (seen.has(offer.id)) fail(`${where}.id "${offer.id}" est utilisé deux fois.`);
    seen.add(offer.id);
    if (!offer.name || offer.name.length > 80) fail(`${where}.name est obligatoire (80 caractères au maximum).`);
    if (typeof offer.price !== 'number' || offer.price < 0) fail(`${where}.price doit être un nombre.`);
    if (offer.regularPrice !== undefined && (typeof offer.regularPrice !== 'number' || offer.regularPrice <= offer.price)) {
      fail(`${where}.regularPrice doit être un nombre plus grand que price.`);
    }
    return {
      id: offer.id,
      name: offer.name,
      price: offer.price,
      regularPrice: offer.regularPrice,
      summary: text(offer.summary),
      description: text(offer.description),
      includes: Array.isArray(offer.includes) ? offer.includes.map(String) : [],
      paymentUrl: checkUrl(offer.paymentUrl, `${where}.paymentUrl`),
    };
  });

  const help = (raw.help ?? []).map((topic, index) => {
    const where = `help[${index}]`;
    if (!OFFER_ID.test(topic.id ?? '')) fail(`${where}.id : lettres minuscules, chiffres et tirets uniquement.`);
    const title = text(topic.title);
    const answer = text(topic.answer);
    if (!title || title.length > 100) fail(`${where}.title est obligatoire (100 caractères au maximum).`);
    if (!answer || answer.length > 1024) fail(`${where}.answer est obligatoire (1024 caractères au maximum).`);
    return { id: topic.id, title, answer };
  });
  if (help.length > 25) fail('help : 25 sujets au maximum.');
  if (new Set(help.map((topic) => topic.id)).size !== help.length) fail('help : deux sujets ont le même id.');

  const install = {
    steps: (raw.install?.steps ?? []).map((step, index) => {
      const title = text(step.title);
      const body = text(step.text);
      if (!title || !body) fail(`install.steps[${index}] : title et text sont obligatoires.`);
      return { title, text: body };
    }),
    notes: (raw.install?.notes ?? []).map(String),
  };
  if (install.steps.length > 10) fail('install.steps : 10 étapes au maximum.');

  const engines = {
    intro: text(raw.engines?.intro),
    list: (raw.engines?.list ?? []).map((engine, index) => {
      if (!engine.name || !engine.controls) fail(`engines.list[${index}] : name et controls sont obligatoires.`);
      return { name: String(engine.name), controls: text(engine.controls), latency: text(engine.latency) };
    }),
    note: text(raw.engines?.note),
  };
  if (engines.list.length > 20) fail('engines.list : 20 moteurs au maximum.');

  const guildId = checkId(raw.guildId, 'guildId');
  const supportRole = checkRole(raw.supportRole, 'supportRole');
  if (supportRole && !guildId) fail('supportRole demande guildId : le serveur dont le tag est suivi.');

  const tickets = raw.tickets ?? {};
  const staffRoleIds = (tickets.staffRoleIds ?? []).map((id, i) => checkId(id, `tickets.staffRoleIds[${i}]`)).filter(Boolean);

  return {
    guildId,
    pricesChannelId: checkId(raw.pricesChannelId, 'pricesChannelId'),
    commandsChannelId: checkId(raw.commandsChannelId, 'commandsChannelId'),
    paymentsChannelId: checkId(raw.paymentsChannelId, 'paymentsChannelId'),
    clientRoleId: checkId(raw.clientRoleId, 'clientRoleId'),
    supportRole,
    brand: {
      name: String(raw.brand?.name || 'REKA'),
      color: parseInt(color.slice(1), 16),
      footer: text(raw.brand?.footer),
    },
    links,
    pricing: {
      currency: String(raw.pricing?.currency || 'EUR'),
      excludingTax: raw.pricing?.excludingTax !== false,
      taxNote: text(raw.pricing?.taxNote),
      attachDiscordId: raw.pricing?.attachDiscordId !== false,
    },
    panel: {
      title: text(raw.panel?.title),
      description: text(raw.panel?.description),
      paymentNote: text(raw.panel?.paymentNote),
    },
    commandsPanel: {
      title: text(raw.commandsPanel?.title),
      description: text(raw.commandsPanel?.description),
    },
    offers,
    afterPayment: text(raw.afterPayment),
    about: {
      title: text(raw.about?.title),
      description: text(raw.about?.description),
      features: (raw.about?.features ?? []).map(String),
      requirements: (raw.about?.requirements ?? []).map(String),
      firstLaunch: text(raw.about?.firstLaunch),
      demo: text(raw.about?.demo),
    },
    license: {
      summary: text(raw.license?.summary),
      allowed: (raw.license?.allowed ?? []).map(String),
      forbidden: (raw.license?.forbidden ?? []).map(String),
      contact: text(raw.license?.contact),
    },
    help,
    install,
    engines,
    tickets: {
      enabled: tickets.enabled === true,
      categoryId: checkId(tickets.categoryId, 'tickets.categoryId'),
      staffRoleIds,
      welcome: text(tickets.welcome),
    },
  };
}

module.exports = { loadConfig, loadEnvFile, ConfigError, ROOT };
