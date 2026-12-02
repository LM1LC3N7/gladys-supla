// -----------------------------------------------------------------------------
// The client of SUPLA Cloud API v3 against the simulated server (HTTPS on
// 127.0.0.1): values strict, errors typed, answers bounded, only the allowed
// actions, the token never in an error.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SuplaError,
  channelOf,
  cleanReason,
  colorOf,
  createApi,
  parseAnswer,
  quotaOf,
  stateOf,
} from '../src/api.js';
import { CH, SECRET_PART, TOKEN, channel, fakeSupla } from './helpers/fakeSupla.js';

async function client(t, options = {}) {
  const fake = await fakeSupla(options);
  t.after(() => fake.close());
  const quotas = [];
  const api = createApi({ token: TOKEN, origin: fake.origin, onQuota: (q) => quotas.push(q) });
  t.after(() => api.close());
  return { fake, api, quotas };
}

test('the channel list: handled functions only, values strict, never 0 for unknown', async (t) => {
  const { fake, api, quotas } = await client(t);
  const list = await api.channels();
  assert.equal(list.items.length, 12);
  assert.equal(list.skipped, 1, 'the thermostat is left out');
  const byId = Object.fromEntries(list.items.map((c) => [c.id, c]));
  assert.deepEqual(byId[CH.thermo].state, { temperature: 21.5 });
  assert.equal(byId[CH.thermo].kind, 'thermometer');
  assert.equal(byId[CH.thermo].name, 'Salon');
  assert.deepEqual(byId[CH.rgb].state, { on: true, brightness: 50, color: 0xff0000 });
  assert.deepEqual(byId[CH.gate].state, { closed: true });
  assert.deepEqual(byId[CH.shutter].state, { shut: 30 });
  const r = fake.requests[0];
  assert.equal(r.path, '/api/v3/channels');
  assert.equal(r.query.include, 'state,connected');
  assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(r.headers.accept, 'application/json');
  assert.match(
    r.headers['user-agent'],
    /^gladys-supla\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-supla\)$/,
  );
  assert.equal(quotas[0].limit, 1000);
  assert.ok(quotas[0].resetIn > 3_500_000);
});

test('stateOf: the "no value" of SUPLA is unknown, never a measure', () => {
  assert.deepEqual(stateOf('thermometer', { temperature: -275 }), { temperature: undefined });
  assert.deepEqual(stateOf('humidity', { humidity: -1 }), { humidity: undefined });
  assert.deepEqual(stateOf('humidityTemperature', { temperature: '21', humidity: null }), {
    temperature: undefined,
    humidity: undefined,
  });
  assert.deepEqual(stateOf('pressure', { value: 0 }), { pressure: undefined });
  assert.deepEqual(stateOf('relay', { on: 1 }), { on: undefined });
  assert.deepEqual(stateOf('dimmer', { on: true, brightness: 101 }), {
    on: true,
    brightness: undefined,
  });
  assert.deepEqual(stateOf('dimmer', { on: true, brightness: 40.5 }), {
    on: true,
    brightness: undefined,
  });
  assert.deepEqual(stateOf('shutter', { shut: 30, isCalibrating: true }), { shut: undefined });
  assert.deepEqual(stateOf('shutter', { shut: 30, motorProblem: true }), { shut: undefined });
  assert.deepEqual(stateOf('gate', {}), { closed: undefined });
  assert.equal(colorOf('0x00FF00'), 0x00ff00);
  assert.equal(colorOf('#0000ff'), 0xff);
  assert.equal(colorOf('red'), undefined);
  assert.equal(colorOf(0x1000000), undefined);
});

test('channelOf: an offline channel has no values; an unknown function is left out', () => {
  const off = channel(1, 'THERMOMETER', { temperature: 20 });
  off.connected = false;
  off.state.connected = false;
  assert.deepEqual(channelOf(off).state, {});
  assert.equal(channelOf(off).connected, false);
  const unknown = channel(1, 'THERMOMETER', { temperature: 20 });
  delete unknown.connected;
  delete unknown.state.connected;
  assert.equal(channelOf(unknown).connected, undefined);
  assert.deepEqual(channelOf(unknown).state, {});
  assert.equal(channelOf(channel(1, 'HVAC_THERMOSTAT', {})), undefined);
  assert.equal(channelOf(channel(1, 'toString', {})), undefined);
  assert.equal(channelOf({ ...channel(1, 'THERMOMETER', {}), id: '1' }), undefined);
  assert.equal(channelOf({ ...channel(1, 'THERMOMETER', {}), id: 0 }), undefined);
  // A name with control and direction characters, cut to 64.
  const rlo = String.fromCharCode(0x202e);
  const bel = String.fromCharCode(7);
  const named = channel(1, 'THERMOMETER', {}, `a${rlo}b${bel}c${'x'.repeat(100)}`);
  assert.equal(channelOf(named).name, `ab c${'x'.repeat(60)}`);
});

test('only the allowed actions can be sent: never TOGGLE, OPEN_CLOSE nor COPY', async (t) => {
  const { fake, api } = await client(t);
  for (const action of ['TOGGLE', 'OPEN_CLOSE', 'COPY', 'REVEAL_PARTIALLY', 'turn_on']) {
    await assert.rejects(api.execute(String(CH.gate), action), (e) => e.kind === 'format', action);
  }
  await assert.rejects(api.execute('1/../x', 'OPEN'), (e) => e.kind === 'format');
  assert.equal(fake.requests.length, 0);
  const res = await api.execute(String(CH.light), 'TURN_ON');
  assert.equal(res.status, 202);
  assert.deepEqual(JSON.parse(fake.requests[0].body), { action: 'TURN_ON' });
  assert.equal(fake.requests[0].method, 'PATCH');
  assert.equal(fake.requests[0].path, `/api/v3/channels/${CH.light}`);
});

test('errors: 401 as JSON or not, 403, 400 with its message, 429 with Retry-After; never the token', async (t) => {
  const { fake, api } = await client(t);
  fake.tokens.clear();
  await assert.rejects(api.channels(), (e) => e.kind === 'unauth' && e.envelope === true);
  fake.replyFor = () => ({ status: 401, body: '<html>proxy</html>' });
  await assert.rejects(api.channels(), (e) => e.kind === 'unauth' && e.envelope === false);
  fake.replyFor = () => ({ status: 403, body: { status: 403, message: 'Forbidden' } });
  await assert.rejects(api.channels(), (e) => e.kind === 'forbidden');
  fake.replyFor = () => ({ status: 400, body: { status: 400, message: `bad ${TOKEN}` } });
  await assert.rejects(api.execute('3', 'TURN_ON'), (e) => {
    assert.equal(e.kind, 'refused');
    assert.ok(!e.message.includes(SECRET_PART));
    return true;
  });
  fake.replyFor = () => ({ status: 429, body: {}, headers: { 'retry-after': '120' } });
  await assert.rejects(api.channels(), (e) => e.kind === 'rate' && e.retryAfter === 120_000);
  fake.replyFor = () => ({ status: 302, body: '', headers: { location: 'https://x' } });
  await assert.rejects(api.channels(), (e) => e.kind === 'redirect');
  fake.replyFor = () => ({ status: 200, body: { not: 'a list' } });
  await assert.rejects(api.channels(), (e) => e.kind === 'format');
});

test('an answer too large is cut before it is read whole; a frozen one times out', async (t) => {
  const { fake, api } = await client(t);
  fake.replyFor = () => ({ status: 200, body: 'x'.repeat(5 * 1024 * 1024) });
  await assert.rejects(api.channels(), (e) => e.kind === 'size');
  fake.replyFor = () => 'silent';
  await assert.rejects(api.channels({ timeout: 300 }), (e) => e.kind === 'timeout');
  // Another channel than the one asked is refused.
  fake.replyFor = (r) =>
    r.path.endsWith('/3') ? { status: 200, body: channel(4, 'DIMMER', {}) } : undefined;
  await assert.rejects(api.channel('3'), (e) => e.kind === 'format');
});

test('a TLS certificate not trusted: refused before any byte', async (t) => {
  const fake = await fakeSupla();
  t.after(() => fake.close());
  const api = createApi({ token: TOKEN, origin: { ...fake.origin, ca: undefined } });
  t.after(() => api.close());
  await assert.rejects(api.channels(), (e) => e.kind === 'tls');
  assert.equal(fake.requests.length, 0);
});

test('quotaOf and parseAnswer read SUPLA headers only against its own Date', () => {
  const date = 'Wed, 02 Dec 2026 10:00:00 GMT';
  const now = Date.parse(date) / 1000;
  assert.deepEqual(
    quotaOf({
      'x-ratelimit-limit': '1000',
      'x-ratelimit-remaining': '5',
      'x-ratelimit-reset': String(now + 60),
      date,
    }),
    { limit: 1000, remaining: 5, resetIn: 60_000 },
  );
  assert.equal(quotaOf({ date }), undefined);
  assert.equal(quotaOf({ 'x-ratelimit-remaining': '5' }).resetIn, undefined);
  assert.throws(() => parseAnswer({ status: 503, headers: {}, body: '' }), SuplaError);
});

test('an error text of SUPLA never repeats the token, even a short secret the pattern misses', async () => {
  const secret = 'abcdEFGH1234-_xy'; // 16 characters: accepted by TOKEN, missed by {20,}
  const token = `${secret}.aHR0cHM6Ly9zdnIxLnN1cGxhLm9yZw==`;
  const out = cleanReason(`bad token ${token} and ${secret} again`, [token, secret]);
  assert.equal(out.includes(secret), false, out);
  assert.equal(out.includes(secret.slice(0, 12)), false, out);
  assert.throws(
    () =>
      parseAnswer(
        { status: 400, headers: {}, body: JSON.stringify({ message: `echo ${token}` }) },
        { secrets: [token] },
      ),
    (err) => !err.message.includes(secret) && !err.message.includes(token),
  );
  // The client hands both the token and its secret alone.
  const api = createApi({
    token,
    origin: { host: 'svr1.supla.org', port: 443 },
    request: async () => ({
      status: 400,
      headers: {},
      body: JSON.stringify({ message: `no ${secret} here` }),
    }),
  });
  await assert.rejects(api.execute('4', 'TURN_OFF'), (err) => !err.message.includes(secret));
});

test('an error text of SUPLA never repeats a token-like run it was not given (another token)', () => {
  const other = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA';
  const out = cleanReason(`refresh ${other} expired`, ['unrelated-secret']);
  assert.equal(out.includes(other), false, out);
});
