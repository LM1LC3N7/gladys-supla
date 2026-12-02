// -----------------------------------------------------------------------------
// SUPLA Cloud API v3, as documented by the OpenAPI description every SUPLA
// Cloud serves at `/api-docs` (supla-api-docs-v3.yaml). Only these routes are
// called (src/constants.js, PATHS):
//   GET   /api/v3/channels?hasFunction=true&include=state,connected
//   GET   /api/v3/channels/<id>?include=state,connected
//   PATCH /api/v3/channels/<id> with an action among SUPLA_ACTIONS (never
//         another one: no TOGGLE, OPEN_CLOSE, COPY, no change of the account).
//
// TLS: the CA check of Node, on the server the token names (the tests give
// their own server and CA; the configuration never can).
// Access: `Authorization: Bearer <token>`. The token is never logged nor put
// in an error message; errors never carry the path nor an answer's text
// beyond a short, cleaned reason. Redirections are never followed.
// -----------------------------------------------------------------------------

import https from 'node:https';
import { isIPv4 } from 'node:net';
import { FUNCTIONS, LIMITS, PATHS, SUPLA_ACTIONS, TIMINGS, USER_AGENT } from './constants.js';

export class SuplaError extends Error {
  /**
   * @param {'unauth'|'forbidden'|'notfound'|'rate'|'refused'|'server'|'redirect'|'network'|'tls'|'timeout'|'size'|'format'|'aborted'} kind
   * @param {string} message never a token
   * @param {{ status?: number, sent?: boolean, retryAfter?: number, envelope?: boolean }} details
   *   sent: the request was written (it may have been done); status: SUPLA
   *   answered; envelope: the error came as JSON (`{ error }` or `{ message }`).
   */
  constructor(kind, message, { status, sent = false, retryAfter, envelope = false } = {}) {
    super(message);
    this.name = 'SuplaError';
    this.kind = kind;
    this.status = status;
    this.sent = sent || status !== undefined;
    this.retryAfter = retryAfter;
    this.envelope = envelope;
  }

  /** SUPLA answered (any status): the request reached it. */
  get answered() {
    return this.status !== undefined;
  }
}

const NETWORK = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ENOTFOUND: 'unknown host name',
  EAI_AGAIN: 'host name not resolved',
  ETIMEDOUT: 'connection timed out',
  EPIPE: 'connection closed',
};

const TLS_CODES =
  /^(CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_|ERR_TLS_|ERR_SSL_|HOSTNAME_MISMATCH|ERR_OSSL)/;

const networkError = (err, sent) => {
  if (err instanceof SuplaError) return err;
  if (!sent && TLS_CODES.test(String(err?.code ?? ''))) {
    return new SuplaError('tls', 'certificate of the server not valid');
  }
  return new SuplaError('network', NETWORK[err?.code] ?? 'network error', { sent });
};

/** A short text of SUPLA: no control character, nothing that looks like a token. */
export function cleanReason(text, secrets = []) {
  let out = typeof text === 'string' ? text.slice(0, 2000) : '';
  for (const s of secrets) if (s) out = out.split(s).join('***');
  return out
    .replace(/[0-9A-Za-z+/=_-]{20,}/g, '***')
    .replace(/[^\x20-\x7e\u00a0-\u024f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** A non-negative integer of a header, or undefined. */
const headerInt = (v) => {
  const text = String(v ?? '').trim();
  return /^\d{1,12}$/.test(text) ? Number(text) : undefined;
};

/** The time of SUPLA (its Date header), ms; undefined when unreadable. */
export const serverTime = (headers) => {
  const t = Date.parse(String(headers?.date ?? ''));
  return Number.isFinite(t) ? t : undefined;
};

/**
 * The quota headers (`X-RateLimit-Limit`, `-Remaining`, `-Reset`, the reset a
 * Unix time in seconds, as the `apiRateLimit.status` of the user): `resetIn`
 * is read against the Date of SUPLA, never the local clock (undefined without
 * both).
 */
export function quotaOf(headers = {}) {
  const limit = headerInt(headers['x-ratelimit-limit']);
  const remaining = headerInt(headers['x-ratelimit-remaining']);
  const reset = headerInt(headers['x-ratelimit-reset']);
  const date = serverTime(headers);
  if (limit === undefined && remaining === undefined) return undefined;
  const resetIn =
    reset !== undefined && date !== undefined ? Math.max(0, reset * 1000 - date) : undefined;
  return { limit, remaining, resetIn };
}

/** Retry-After (seconds, decimals accepted, or an HTTP date) -> ms, or undefined. */
export function retryAfterOf(value, serverDate) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  if (/^\d{1,9}(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  // An HTTP date is compared with SUPLA's own Date header, never with the
  // local clock; without a readable one, the default pause applies.
  const date = Date.parse(text);
  const now = Date.parse(String(serverDate ?? ''));
  return Number.isFinite(date) && Number.isFinite(now) ? Math.max(0, date - now) : undefined;
}

/**
 * One request; resolves { status, headers, body }. `beforeSend()` runs once
 * the TLS connection is up, just before the first byte of the request: it may
 * throw to cancel (nothing sent).
 */
export function apiRequest({
  origin,
  method,
  path,
  token,
  json,
  timeout = TIMINGS.readTimeout,
  idleTimeout = TIMINGS.idleTimeout,
  maxBytes = LIMITS.objectBytes,
  beforeSend,
  signal,
  agent,
}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    let idle;
    let req;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(idle);
      signal?.removeEventListener('abort', onAbort);
      if (err) req?.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const onAbort = () => settle(new SuplaError('aborted', 'stopped', { sent }));
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => settle(new SuplaError('timeout', 'SUPLA stopped answering', { sent })),
        idleTimeout,
      );
    };
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const timer = setTimeout(
      () => settle(new SuplaError('timeout', 'no answer within the delay', { sent })),
      Math.max(1, timeout),
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      req = https.request({
        host: origin.host,
        port: origin.port,
        servername: origin.servername ?? (isIPv4(origin.host) ? undefined : origin.host),
        ca: origin.ca,
        method,
        path,
        headers,
        agent,
      });
    } catch {
      // An invalid header value (refused by Node before any byte is written).
      settle(new SuplaError('format', 'request not built'));
      return;
    }
    // Nothing is written before the connection is up and beforeSend agreed.
    const go = () => {
      if (settled) return;
      try {
        beforeSend?.();
      } catch (err) {
        settle(err);
        return;
      }
      sent = true;
      armIdle();
      req.end(body);
    };
    req.on('socket', (socket) => {
      if (settled) return;
      if (
        socket.connecting ||
        (socket.encrypted && !socket.authorized && !socket.authorizationError)
      ) {
        socket.once('secureConnect', go);
      } else {
        go();
      }
    });
    req.on('response', (res) => {
      armIdle();
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        settle(new SuplaError('size', 'answer too large', { status: res.statusCode }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          settle(new SuplaError('size', 'answer too large', { status: res.statusCode }));
          return;
        }
        chunks.push(chunk);
        armIdle();
      });
      res.on('end', () =>
        settle(undefined, {
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', (err) => settle(networkError(err, true)));
    });
    req.on('error', (err) => settle(networkError(err, sent)));
  });
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The JSON of an answer, or the SuplaError it is. A 401 is "token not taken"
 * for the caller to judge (a refusal of the token only on the channel list,
 * and only as JSON: `{ "error": "invalid_grant", ... }` of the OAuth server or
 * `{ "status": 401, "message": ... }`); a 403 is "this token lacks the scope".
 */
export function parseAnswer({ status, headers = {}, body }, { secrets = [] } = {}) {
  let json;
  try {
    json = body ? JSON.parse(body) : undefined;
  } catch {
    json = undefined;
  }
  const envelope =
    isObject(json) && (typeof json.error === 'string' || typeof json.message === 'string');
  const at = { status, envelope };
  if (status >= 300 && status < 400) {
    throw new SuplaError('redirect', `redirected (HTTP ${status})`, at);
  }
  if (status === 401) throw new SuplaError('unauth', 'token not taken (HTTP 401)', at);
  if (status === 403) {
    throw new SuplaError('forbidden', 'not allowed for this token (HTTP 403)', at);
  }
  if (status === 429) {
    throw new SuplaError('rate', 'too many requests (HTTP 429)', {
      ...at,
      retryAfter: retryAfterOf(headers['retry-after'], headers.date),
    });
  }
  if (status === 404) throw new SuplaError('notfound', 'not found (HTTP 404)', at);
  if (status >= 500) {
    throw new SuplaError('server', `HTTP ${status}`, {
      ...at,
      retryAfter: retryAfterOf(headers['retry-after'], headers.date),
    });
  }
  if (status >= 400) {
    const reason = envelope ? cleanReason(json.message ?? json.error, secrets) : '';
    throw new SuplaError('refused', reason ? `${reason} (HTTP ${status})` : `HTTP ${status}`, at);
  }
  if (status < 200 || status >= 300) throw new SuplaError('format', `HTTP ${status}`, at);
  return json;
}

const notSupla = () => new SuplaError('format', 'not an answer of SUPLA Cloud');

const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** A name shown in Gladys: printable, no direction override, at most 64 characters (code points). */
export function cleanName(v) {
  if (typeof v !== 'string') return undefined;
  const text = v
    .slice(0, 1000)
    .replace(BIDI, '')
    .replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return undefined;
  return [...text].slice(0, LIMITS.nameLength).join('').trim();
}

/** A channel id: a positive safe integer, as a string of digits. */
export const CHANNEL_ID = /^[1-9]\d{0,15}$/;
export const channelIdOf = (v) => (Number.isSafeInteger(v) && v > 0 ? String(v) : undefined);

const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const percent = (v) => (Number.isInteger(v) && v >= 0 && v <= 100 ? v : undefined);
const round2 = (n) => Math.round(n * 100) / 100;

/** A temperature: SUPLA gives -275 (or below -273.15) when the sensor has none. */
const temperatureOf = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > -273 && v < 1000 ? round2(v) : undefined;
/** A humidity: -1 (or anything out of 0..100) is "no value". */
const humidityOf = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? round2(v) : undefined;
/** A pressure (hPa): 0 or less is "no value". */
const pressureOf = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 2000 ? round2(v) : undefined;

/** A color: `"0xFF0000"` (the state) or an integer, 0x000000..0xFFFFFF; else unknown. */
export function colorOf(v) {
  if (Number.isInteger(v)) return v >= 0 && v <= 0xffffff ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const m = /^(?:0x|#)([0-9a-fA-F]{6})$/.exec(v.trim());
  return m ? Number.parseInt(m[1], 16) : undefined;
}

/** The values of a channel's state, per kind: strict, anything else unknown (never 0). */
export function stateOf(kind, s) {
  if (!isObject(s)) return {};
  switch (kind) {
    case 'thermometer':
      return { temperature: temperatureOf(s.temperature) };
    case 'humidity':
      return { humidity: humidityOf(s.humidity) };
    case 'humidityTemperature':
      return { temperature: temperatureOf(s.temperature), humidity: humidityOf(s.humidity) };
    case 'pressure':
      return { pressure: pressureOf(s.value) };
    case 'opening':
    case 'gate':
    case 'garage':
    case 'lock':
      // `hi` is true when the opening sensor reads closed.
      return { closed: bool(s.hi) };
    case 'light':
    case 'relay':
      return { on: bool(s.on) };
    case 'dimmer':
      return { on: bool(s.on), brightness: percent(s.brightness) };
    case 'rgb':
      return { on: bool(s.on), brightness: percent(s.color_brightness), color: colorOf(s.color) };
    case 'dimmerRgb':
      return { on: bool(s.on), brightness: percent(s.brightness), color: colorOf(s.color) };
    case 'shutter': {
      // A shutter calibrating, not calibrated or with a motor problem has no position.
      const flags = [
        'isCalibrating',
        'is_calibrating',
        'notCalibrated',
        'calibrationFailed',
        'calibrationLost',
        'motorProblem',
      ];
      if (flags.some((f) => s[f] === true)) return { shut: undefined };
      return { shut: percent(s.shut) };
    }
    default:
      return {};
  }
}

/**
 * A channel of `/channels` or `/channels/<id>`: { id, name, fn, kind,
 * connected, state }, or undefined (not understood, or a function not handled).
 * `connected` is true only when SUPLA says so (the channel or its state).
 */
export function channelOf(item) {
  if (!isObject(item)) return undefined;
  const id = channelIdOf(item.id);
  if (!id) return undefined;
  const fn = isObject(item.function) ? item.function.name : undefined;
  if (typeof fn !== 'string' || !Object.hasOwn(FUNCTIONS, fn)) return undefined;
  const kind = FUNCTIONS[fn];
  const s = isObject(item.state) ? item.state : undefined;
  const flags = [item.connected, s?.connected];
  let connected;
  if (flags.includes(false)) connected = false;
  else if (flags.includes(true)) connected = true;
  return {
    id,
    name: cleanName(item.caption),
    fn,
    kind,
    connected,
    state: connected === true ? stateOf(kind, s) : {},
  };
}

/**
 * A client of one account: its token and server are frozen for the client's
 * life (a configuration saved meanwhile never sends its token through an older
 * client). `onQuota(quota)` gets the quota headers of every answer.
 */
export function createApi({ token, origin, signal, request, onQuota }) {
  const agent = request
    ? undefined
    : new https.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2 });
  const send = request ?? apiRequest;
  const call = async (method, path, options = {}) => {
    const answer = await send({ origin, method, path, token, signal, agent, ...options });
    const quota = quotaOf(answer.headers);
    if (quota) onQuota?.(quota);
    // The whole token and its secret alone (a short one escapes the pattern of cleanReason).
    const json = parseAnswer(answer, { secrets: [token, token?.split('.')[0]] });
    return { json, status: answer.status, date: serverTime(answer.headers) };
  };
  return {
    token,
    close: () => agent?.destroy(),
    /** The channels with a function (the list is never paged by SUPLA); `skipped`: not handled. */
    channels: async (o) => {
      const { json, date } = await call('GET', PATHS.channels, {
        maxBytes: LIMITS.listBytes,
        ...o,
      });
      if (!Array.isArray(json)) throw notSupla();
      const items = [];
      let skipped = 0;
      for (const item of json) {
        const c = channelOf(item);
        if (c === undefined) skipped += 1;
        else items.push(c);
      }
      const overflow = items.length > LIMITS.channels;
      return { items: items.slice(0, LIMITS.channels), skipped, overflow, date };
    },
    /** One channel read again (a command decides on it). Another id than asked is refused. */
    channel: async (id, o) => {
      const { json, date } = await call('GET', PATHS.channel(id), o);
      if (!isObject(json) || channelIdOf(json.id) !== id) {
        throw new SuplaError('format', 'not the channel asked');
      }
      return { channel: channelOf(json), date };
    },
    /**
     * One action on one channel; answered 202 once SUPLA Cloud committed it.
     * A connection of its own (never a kept one the server may have closed
     * meanwhile: a reset would leave the command unknown).
     */
    execute: async (id, action, params = {}, o = {}) => {
      if (!SUPLA_ACTIONS.includes(action) || !CHANNEL_ID.test(id)) {
        throw new SuplaError('format', 'action not allowed');
      }
      const { status } = await call('PATCH', PATHS.execute(id), {
        json: { action, ...params },
        agent: false,
        ...o,
      });
      return { status };
    },
  };
}
