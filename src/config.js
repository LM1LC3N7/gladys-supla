// -----------------------------------------------------------------------------
// The configuration of the manifest `config_schema`, normalized. Nothing here
// talks to the network.
//
// A SUPLA personal access token is made of two parts joined by a dot: a random
// secret, then the address of the SUPLA Cloud that issued it, in base64
// (`<secret>.aHR0cHM6Ly9zdnIxLnN1cGxhLm9yZw==` is `https://svr1.supla.org`). The
// token is only ever sent to that address (its own server), in HTTPS.
// -----------------------------------------------------------------------------

import { LANGUAGES, POLL_INTERVAL } from './constants.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). */
export const DEFAULT_CONFIG = {
  poll_interval: POLL_INTERVAL.default,
  allow_relays: false,
  allow_open_gates: false,
  allow_open_doors: false,
  language: 'fr',
};

/** The whole token: letters, digits, `-`, `_`, then a dot and base64 (standard or URL). */
export const TOKEN = /^[A-Za-z0-9_-]{16,200}\.[A-Za-z0-9+/_-]{8,400}={0,2}$/;

/** A host name (letters, digits, dots, dashes); never anything else (IP addresses refused below). */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Only true (or "true") turns an option on: anything else keeps it off. */
const on = (raw) => raw === true || raw === 'true';

const bounded = (raw, { min, max, default: fallback }) => {
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : fallback;
};

/**
 * The server a token was issued by: `{ url, hostname, port }`, or `{ error }`.
 * HTTPS only, no user, no query, no path beyond `/`, a public host name (no IP, no localhost).
 */
export function serverOf(token) {
  const dot = token.lastIndexOf('.');
  const encoded = token
    .slice(dot + 1)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  let text;
  try {
    text = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    return { error: 'bad-server' };
  }
  if (!/^[\x21-\x7e]{8,200}$/.test(text)) return { error: 'bad-server' };
  let url;
  try {
    url = new URL(text);
  } catch {
    return { error: 'bad-server' };
  }
  if (url.protocol !== 'https:') return { error: 'not-https' };
  if (url.username || url.password || url.search || url.hash) return { error: 'bad-server' };
  if (url.pathname !== '/' && url.pathname !== '') return { error: 'bad-server' };
  if (!HOST.test(url.hostname)) return { error: 'bad-server' };
  // A public name only: no IP address (2130706433 and 0 become IPv4 in URL),
  // no single label, no localhost (no public authority signs them).
  const labels = url.hostname.split('.');
  const top = labels[labels.length - 1];
  if (labels.length < 2 || !/[a-z]/.test(top) || top === 'localhost') {
    return { error: 'bad-server' };
  }
  const port = url.port === '' ? 443 : Number(url.port);
  return { url: url.origin, hostname: url.hostname, port };
}

function tokenOf(c) {
  const token = typeof c.token === 'string' ? c.token.trim() : '';
  if (token === '') return { error: 'no-token' };
  if (/^bearer\s/i.test(token)) return { error: 'bearer' };
  if (!TOKEN.test(token)) return { error: 'bad-token' };
  const server = serverOf(token);
  if (server.error) return { error: server.error };
  return { token, server };
}

/**
 * @returns {{ token: string, server: { url: string, hostname: string, port: number } | null,
 *   error?: string, pollInterval: number, allowRelays: boolean, allowOpenGates: boolean,
 *   allowOpenDoors: boolean, language: 'fr'|'en' }}
 */
export function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const tok = tokenOf(c);
  return {
    token: tok.error ? '' : tok.token,
    server: tok.error ? null : tok.server,
    error: tok.error,
    pollInterval: bounded(c.poll_interval, POLL_INTERVAL),
    allowRelays: on(c.allow_relays),
    allowOpenGates: on(c.allow_open_gates),
    allowOpenDoors: on(c.allow_open_doors),
    language: LANGUAGES.includes(c.language) ? c.language : DEFAULT_CONFIG.language,
  };
}

/** Two configurations that run the same way (a reconnection to Gladys keeps everything). */
export const sameConfig = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The parts of the configuration that make another session (the token). */
export const sameSession = (a, b) => a.token === b.token && !a.error && !b.error;
