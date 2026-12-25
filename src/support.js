'use strict';

// Rôle de soutien : donné aux membres qui affichent le tag du serveur à côté de
// leur pseudo, retiré quand ils l'enlèvent.
//
// Discord signale chaque changement de profil d'un membre : le rôle suit en
// direct. Toutes les 10 minutes et au démarrage, le bot relit aussi la liste des
// membres, pour rattraper ce qui a changé pendant un arrêt ou une coupure.
// data/soutiens.json garde la liste des membres vus avec le tag : seuls ceux-là
// perdent le rôle. Un rôle donné à la main à quelqu'un sans tag n'est pas touché.

const fs = require('node:fs');
const path = require('node:path');
const { ApplicationFlags, GatewayDispatchEvents, PermissionFlagsBits, REST, Routes } = require('discord.js');
const { ROOT } = require('./config');
const log = require('./log');

const INTERVAL = 10 * 60 * 1000;
const RETRY = 60 * 1000; // après une erreur, le temps de la corriger
const PAGE = 1000; // maximum de Discord
const STATE_FILE = path.join(ROOT, 'data', 'soutiens.json');
const NO_INTENT =
  'le bot ne peut pas voir les membres. Active « Server Members Intent » dans le Discord Developer Portal ' +
  '(onglet Bot), puis redémarre le bot.';

// Lu par /diagnostic.
const status = { lastSync: null, lastError: null, count: 0 };

/**
 * « Server Members Intent » est-il activé dans le Developer Portal ?
 * Le demander sans qu'il le soit ferait refuser la connexion de tout le bot.
 */
async function hasMembersIntent(token, rest = new REST()) {
  try {
    const { flags = 0 } = await rest.setToken(token).get(Routes.currentApplication());
    return (flags & (ApplicationFlags.GatewayGuildMembers | ApplicationFlags.GatewayGuildMembersLimited)) !== 0;
  } catch (err) {
    log.warn(`« Server Members Intent » non vérifié : ${err.message}`);
    return false;
  }
}

/** Lettres et chiffres seulement : « ⭐ Soutient » et « soutient » sont le même nom. */
function plainName(name) {
  return name.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}

/** Ce qui empêche le bot de donner ce rôle, ou null. */
function roleProblem(guild, role) {
  const me = guild.members.me;
  if (role.managed) return `${role.name} est géré par Discord ou par une intégration : il ne peut pas être donné.`;
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) return "Le bot n'a pas la permission « Gérer les rôles ».";
  if (me.roles.highest.comparePositionTo(role) <= 0) {
    return `Place le rôle du bot au-dessus de « ${role.name} » dans Paramètres du serveur → Rôles.`;
  }
  return null;
}

/** Le rôle de config.supportRole (identifiant ou nom), et ce qui empêche de le donner. */
function findSupportRole(guild, config) {
  const wanted = config.supportRole;
  const byId = guild.roles.cache.get(wanted);
  const matches = byId
    ? [byId]
    : [...guild.roles.cache.filter((role) => role.id !== guild.id && plainName(role.name) === plainName(wanted)).values()];
  if (matches.length === 0) return { role: null, problem: `Rôle « ${wanted} » introuvable sur le serveur (supportRole).` };
  if (matches.length > 1) {
    return { role: null, problem: `Plusieurs rôles s'appellent « ${wanted} » : mets l'identifiant du bon dans supportRole.` };
  }
  return { role: matches[0], problem: roleProblem(guild, matches[0]) };
}

function readState(file) {
  try {
    const ids = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(ids)) return new Set(ids);
    throw new Error('format inattendu');
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn(`${path.relative(ROOT, file)} illisible (${err.message}) : il est recréé.`);
    return new Set();
  }
}

function writeState(file, ids) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify([...ids]));
  fs.renameSync(`${file}.tmp`, file);
}

function explain(err) {
  if (err.code === 50001) return NO_INTENT;
  if (err.code === 50013) return 'Le bot ne peut pas gérer ce rôle : donne-lui « Gérer les rôles » et place son rôle au-dessus.';
  return err.message;
}

/**
 * Suit le tag des membres. start() écoute Discord et relit la liste toutes les
 * 10 minutes ; sync() fait une seule relecture ; onMember() traite un membre.
 * Les membres sont au format de l'API Discord, le même en direct et dans la liste.
 */
function watchSupport(client, config, { stateFile = STATE_FILE, interval = INTERVAL } = {}) {
  const tagged = readState(stateFile);
  let queue = Promise.resolve();
  let timer = null;

  function target() {
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) throw new Error(`Le bot n'est pas sur le serveur ${config.guildId} (guildId).`);
    const { role, problem } = findSupportRole(guild, config);
    if (problem) throw new Error(problem);
    return { guild, role };
  }

  function remember(userId, wearing) {
    if (tagged.has(userId) === wearing) return;
    if (wearing) tagged.add(userId);
    else tagged.delete(userId);
    status.count = tagged.size;
    writeState(stateFile, tagged);
  }

  async function apply({ user, roles }) {
    // Sans primary_guild, le tag est inconnu : ne rien changer.
    if (user.bot || user.primary_guild === undefined) return;
    const wearing = user.primary_guild?.identity_enabled === true && user.primary_guild.identity_guild_id === config.guildId;
    if (!wearing && !tagged.has(user.id)) return;

    const { guild, role } = target();
    try {
      if (wearing && !roles.includes(role.id)) {
        await guild.members.addRole({ user: user.id, role: role.id, reason: 'Affiche le tag du serveur' });
        log.info(`Rôle « ${role.name} » donné à ${user.username}.`);
      } else if (!wearing) {
        await guild.members.removeRole({ user: user.id, role: role.id, reason: "N'affiche plus le tag du serveur" });
        log.info(`Rôle « ${role.name} » retiré à ${user.username}.`);
      }
    } catch (err) {
      if (err.code !== 10007) throw err; // 10007 : parti du serveur entre-temps
    }
    remember(user.id, wearing);
  }

  /** Un membre à la fois : deux changements rapprochés sont traités dans l'ordre. */
  function enqueue(member) {
    const done = queue.then(() => apply(member));
    queue = done.catch(() => {});
    return done;
  }

  function report(err) {
    const message = explain(err);
    if (message !== status.lastError) log.error(`Rôle de soutien : ${message}`);
    status.lastError = message;
  }

  async function onMember(member) {
    if (member.guild_id !== config.guildId) return;
    await enqueue(member).catch(report);
  }

  /** Relit tous les membres et corrige les rôles. */
  async function sync() {
    const { guild } = target();
    const present = new Set();
    let after = '0';
    for (;;) {
      const query = new URLSearchParams({ limit: String(PAGE), after });
      const members = await client.rest.get(Routes.guildMembers(guild.id), { query });
      for (const member of members) {
        present.add(member.user.id);
        await enqueue(member);
      }
      if (members.length < PAGE) break;
      after = members.at(-1).user.id;
    }
    for (const id of [...tagged]) if (!present.has(id)) remember(id, false);
  }

  async function tick() {
    try {
      await sync();
      if (status.lastError) log.info('Rôle de soutien rétabli.');
      else if (!status.lastSync) log.info(`Rôle de soutien actif : ${tagged.size} membre(s) avec le tag du serveur.`);
      status.lastError = null;
      status.lastSync = Date.now();
      status.count = tagged.size;
    } catch (err) {
      report(err);
    }
    timer = setTimeout(tick, status.lastError ? Math.min(RETRY, interval) : interval);
  }

  return {
    onMember,
    sync,
    start() {
      client.ws.on(GatewayDispatchEvents.GuildMemberUpdate, onMember);
      client.ws.on(GatewayDispatchEvents.GuildMemberAdd, onMember);
      return tick();
    },
    stop() {
      client.ws.off(GatewayDispatchEvents.GuildMemberUpdate, onMember);
      client.ws.off(GatewayDispatchEvents.GuildMemberAdd, onMember);
      clearTimeout(timer);
    },
  };
}

/** Lance le suivi du tag si supportRole est rempli et que le bot peut voir les membres. */
function startSupportWatch(client, config, { membersIntent, ...options }) {
  if (!config.supportRole) return null;
  if (!membersIntent) {
    status.lastError = NO_INTENT;
    log.error(`Rôle de soutien : ${NO_INTENT}`);
    return null;
  }
  const watcher = watchSupport(client, config, options);
  watcher.start();
  return watcher;
}

function supportStatus() {
  return { ...status };
}

module.exports = { watchSupport, startSupportWatch, supportStatus, hasMembersIntent, findSupportRole, roleProblem };
