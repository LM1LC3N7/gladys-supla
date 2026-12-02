// -----------------------------------------------------------------------------
// A simulated SUPLA Cloud API v3, written from its OpenAPI description
// (`/api-docs/supla-api-docs-v3.yaml`, read on 2026-12-02): GET /channels and
// /channels/<id> with `include=state,connected`, PATCH /channels/<id> with an
// action (202, empty body; 400 `{ status, message }` when the function cannot
// do it), the OAuth error of a bad token (401 `{ error, error_description }`),
// the rate limit headers (X-RateLimit-Limit/-Remaining/-Reset). Real HTTPS on
// 127.0.0.1 with the kit's self-signed certificate (the client trusts it as
// its CA, with the name `device`). Every request is recorded; answers can be
// replaced per request (`replyFor`), delayed (`latencyMs`) or held
// (`silent`). Actions apply after `applyDelayMs`. No real account was used.
// -----------------------------------------------------------------------------

import { createServer } from 'node:https';
import { certs } from '../kit/certs.mjs';

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
/** A token of the server `svr1.supla.test` (the address after the dot, in base64). */
export const TOKEN = `NzQ5ZWQ0YjQ1ZTkzN2E0ZGM2ZDlhYzFhN2Y5MGI1MmQ4.${b64('https://svr1.supla.test')}`;
export const OTHER_TOKEN = `ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA4.${b64('https://svr2.supla.test')}`;
export const SECRET_PART = TOKEN.split('.')[0];

/** The channel fixtures: id -> [function name, state, caption]. */
export const CH = {
  thermo: 1,
  ht: 2,
  light: 3,
  dimmer: 4,
  relay: 5,
  shutter: 6,
  gate: 7,
  garage: 8,
  lock: 9,
  rgb: 10,
  window: 11,
  thermostat: 12,
  pressure: 13,
};

const FUNCTION_ACTIONS = {
  LIGHTSWITCH: ['TURN_ON', 'TURN_OFF', 'TOGGLE'],
  POWERSWITCH: ['TURN_ON', 'TURN_OFF', 'TOGGLE'],
  DIMMER: ['TURN_ON', 'TURN_OFF', 'TOGGLE', 'SET_RGBW_PARAMETERS'],
  RGBLIGHTING: ['TURN_ON', 'TURN_OFF', 'TOGGLE', 'SET_RGBW_PARAMETERS'],
  CONTROLLINGTHEROLLERSHUTTER: ['SHUT', 'REVEAL', 'REVEAL_PARTIALLY', 'SHUT_PARTIALLY', 'STOP'],
  CONTROLLINGTHEGATE: ['OPEN', 'CLOSE', 'OPEN_CLOSE'],
  CONTROLLINGTHEGARAGEDOOR: ['OPEN', 'CLOSE', 'OPEN_CLOSE'],
  CONTROLLINGTHEDOORLOCK: ['OPEN'],
};

export const channel = (id, fn, state, caption = `Channel ${id}`) => ({
  id,
  channelNumber: id - 1,
  caption,
  altIcon: 0,
  hidden: false,
  inheritedLocation: true,
  iodeviceId: 100,
  locationId: 1,
  functionId: 0,
  function: { id: 0, name: fn, caption: fn, output: Boolean(FUNCTION_ACTIONS[fn]) },
  typeId: 2900,
  type: { id: 2900, name: 'RELAY', caption: 'Relay' },
  connected: true,
  state: { connected: true, ...state },
});

export const fixtures = () => [
  channel(CH.thermo, 'THERMOMETER', { temperature: 21.5 }, 'Salon'),
  channel(CH.ht, 'HUMIDITYANDTEMPERATURE', { temperature: 20.1, humidity: 45 }, 'Cave'),
  channel(CH.light, 'LIGHTSWITCH', { on: false }, 'Lampe'),
  channel(CH.dimmer, 'DIMMER', { on: true, brightness: 40 }, 'Variateur'),
  channel(CH.relay, 'POWERSWITCH', { on: false, currentOverload: false }, 'Pompe'),
  channel(CH.shutter, 'CONTROLLINGTHEROLLERSHUTTER', { shut: 30, isCalibrating: false }, 'Volet'),
  channel(CH.gate, 'CONTROLLINGTHEGATE', { hi: true, partial_hi: false }, 'Portail'),
  channel(CH.garage, 'CONTROLLINGTHEGARAGEDOOR', { hi: true }, 'Garage'),
  channel(CH.lock, 'CONTROLLINGTHEDOORLOCK', {}, 'Porte'),
  channel(CH.rgb, 'RGBLIGHTING', { on: true, color: '0xFF0000', color_brightness: 50 }, 'RVB'),
  channel(CH.window, 'OPENINGSENSOR_WINDOW', { hi: false }, 'Fenêtre'),
  channel(CH.thermostat, 'HVAC_THERMOSTAT', { heating: false }, 'Thermostat'),
  channel(CH.pressure, 'PRESSURESENSOR', { value: 1013.2 }, 'Pression'),
];

const invalidToken = {
  status: 401,
  body: { error: 'invalid_grant', error_description: 'The access token provided is invalid.' },
};

export async function fakeSupla(options = {}) {
  const sockets = new Set();
  const timers = new Set();
  const fake = {
    channels: fixtures(),
    tokens: new Set([TOKEN, OTHER_TOKEN]),
    /** 'list' | 'channel' | 'execute': answered 403 (scope missing). */
    forbid: new Set(),
    dateOffset: 0,
    applyDelayMs: 0,
    latencyMs: 0,
    quota: { limit: 1000, remaining: 900, resetInS: 3600 },
    /** (request) => { status, body, headers } | 'silent' | 'drop' | undefined */
    replyFor: undefined,
    requests: [],
    /** The actions taken: { id, action, params }. */
    actions: [],
    ...options,
    serverNow() {
      return Date.now() + this.dateOffset;
    },
    count(match) {
      return this.requests.filter((r) => `${r.method} ${r.path}`.includes(match)).length;
    },
    patches(id) {
      return this.requests.filter(
        (r) => r.method === 'PATCH' && (id === undefined || r.path === `/api/v3/channels/${id}`),
      );
    },
    ch(id) {
      return this.channels.find((c) => c.id === id);
    },
  };
  const authorized = (req) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    return Boolean(m && fake.tokens.has(m[1]));
  };
  const view = (c, r) => {
    const include = String(r.query.include ?? '').split(',');
    const out = { ...c };
    if (!include.includes('state')) delete out.state;
    if (!include.includes('connected')) delete out.connected;
    return out;
  };
  const apply = (c, json) => {
    const s = c.state;
    switch (json.action) {
      case 'TURN_ON':
        s.on = true;
        break;
      case 'TURN_OFF':
        s.on = false;
        break;
      case 'SET_RGBW_PARAMETERS':
        if (json.brightness !== undefined) s.brightness = json.brightness;
        if (json.color_brightness !== undefined) s.color_brightness = json.color_brightness;
        if (json.color !== undefined) {
          s.color = `0x${Number(json.color).toString(16).toUpperCase().padStart(6, '0')}`;
        }
        break;
      case 'REVEAL':
        s.shut = 0;
        break;
      case 'SHUT':
        s.shut = 100;
        break;
      case 'SHUT_PARTIALLY':
        s.shut = json.percentage;
        break;
      case 'OPEN':
        if ('hi' in s) s.hi = false;
        break;
      case 'CLOSE':
        if ('hi' in s) s.hi = true;
        break;
      default:
    }
  };
  const route = (r) => {
    if (!authorized(r)) return invalidToken;
    const get = r.method === 'GET';
    if (get && r.path === '/api/v3/channels') {
      if (fake.forbid.has('list'))
        return { status: 403, body: { status: 403, message: 'Forbidden' } };
      return { status: 200, body: fake.channels.map((c) => view(c, r)) };
    }
    const m = /^\/api\/v3\/channels\/(\d+)$/.exec(r.path);
    if (m) {
      const c = fake.ch(Number(m[1]));
      if (!c) return { status: 404, body: { status: 404, message: 'Channel not found' } };
      if (get) {
        if (fake.forbid.has('channel'))
          return { status: 403, body: { status: 403, message: 'Forbidden' } };
        return { status: 200, body: view(c, r) };
      }
      if (r.method === 'PATCH') {
        if (fake.forbid.has('execute')) {
          return { status: 403, body: { status: 403, message: 'Forbidden' } };
        }
        let json;
        try {
          json = JSON.parse(r.body);
        } catch {
          return { status: 400, body: { status: 400, message: 'Invalid JSON' } };
        }
        if (!(FUNCTION_ACTIONS[c.function.name] ?? []).includes(json?.action)) {
          return {
            status: 400,
            body: { status: 400, message: 'Cannot execute requested action on this channel.' },
          };
        }
        fake.actions.push({ id: c.id, ...json });
        const timer = setTimeout(() => {
          timers.delete(timer);
          apply(c, json);
        }, fake.applyDelayMs);
        timers.add(timer);
        return { status: 202, body: '' };
      }
    }
    return { status: 404, body: { status: 404, message: 'Not found' } };
  };

  const server = createServer(
    { key: certs.device.key, cert: certs.device.cert },
    async (req, res) => {
      res.on('error', () => {});
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const url = new URL(req.url, 'https://127.0.0.1');
      const r = {
        at: performance.now(),
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      fake.requests.push(r);
      const latency = typeof fake.latencyMs === 'function' ? fake.latencyMs(r) : fake.latencyMs;
      if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency));
      if (res.destroyed) return;
      const answer = fake.replyFor?.(r) ?? route(r);
      if (answer === 'silent') return;
      if (answer === 'drop') {
        req.socket.destroy();
        return;
      }
      if (fake.quota.remaining > 0) fake.quota.remaining -= 1;
      const now = fake.serverNow();
      const text = typeof answer.body === 'string';
      const payload = text ? answer.body : JSON.stringify(answer.body);
      res.writeHead(answer.status, {
        'content-type': text ? 'text/html' : 'application/json',
        date: new Date(now).toUTCString(),
        'x-ratelimit-limit': String(fake.quota.limit),
        'x-ratelimit-remaining': String(fake.quota.remaining),
        'x-ratelimit-reset': String(Math.floor(now / 1000) + fake.quota.resetInS),
        ...(answer.headers ?? {}),
      });
      res.end(payload);
    },
  );
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.port = server.address().port;
  /** The origin the app is given in the tests (never from the configuration). */
  fake.origin = { host: '127.0.0.1', port: fake.port, servername: 'device', ca: certs.device.cert };
  fake.close = async () => {
    for (const timer of timers) clearTimeout(timer);
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return fake;
}
