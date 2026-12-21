'use strict';

// Dernière version de REKA : le version.json publié avec chaque build, celui que
// REKA lit pour ses mises à jour automatiques. Gardé 10 minutes en mémoire.

const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, info: null };

async function latestVersion(url) {
  if (cache.info && Date.now() - cache.at < CACHE_MS) return cache.info;
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const info = JSON.parse(await response.text());
  if (typeof info?.version !== 'string') throw new Error('version.json sans numéro de version');
  cache = { at: Date.now(), info };
  return info;
}

module.exports = { latestVersion };
