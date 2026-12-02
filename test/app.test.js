// -----------------------------------------------------------------------------
// The reading loop against the simulated SUPLA Cloud: Discovery, states (never
// stale, never text as 0), the token sent only to its own server, refusal
// kept, 403 not a refusal, pauses, quota, /data, getConfig() failing.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, normalizeMemory, tokenMark } from '../src/store.js';
import { testClock } from './kit/clock.mjs';
import { CH, OTHER_TOKEN, SECRET_PART, TOKEN } from './helpers/fakeSupla.js';
import { idle, online, pause, setup, stateOf, statusText, until, within } from './helpers/setup.js';

test('Discovery and states: one device per handled channel, values of the read', async (t) => {
  const ctx = await online(t);
  const found = ctx.gladys.fake.discoveredDevices;
  assert.equal(found.length, 12);
  const thermo = found.find((d) => d.external_id.endsWith(`:${CH.thermo}`));
  assert.equal(thermo.name, 'Salon');
  assert.equal(thermo.model, 'SUPLA THERMOMETER');
  assert.equal(stateOf(ctx, CH.thermo, 'temperature'), 21.5);
  assert.equal(stateOf(ctx, CH.ht, 'humidity'), 45);
  assert.equal(stateOf(ctx, CH.light, 'power'), 0);
  assert.equal(stateOf(ctx, CH.dimmer, 'brightness'), 40);
  assert.equal(stateOf(ctx, CH.shutter, 'position'), 70, '30 % shut = 70 % open');
  assert.equal(stateOf(ctx, CH.gate, 'closed'), 1);
  assert.equal(stateOf(ctx, CH.window, 'closed'), 0);
  assert.equal(stateOf(ctx, CH.rgb, 'color'), 0xff0000);
  assert.equal(stateOf(ctx, CH.pressure, 'pressure'), 1013.2);
  assert.match(statusText(ctx), /Connected: 12 channel\(s\), 0 offline; read every 60 s/);
  assert.match(statusText(ctx), /1 channel\(s\) of a kind this version does not handle/);
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
  // Only the server of the token, once per client.
  assert.ok(ctx.hosts.length >= 1 && ctx.hosts.every((h) => h === 'svr1.supla.test:443'));
});

test('an offline channel publishes nothing (never a stale value) and shows a badge', async (t) => {
  const ctx = await online(t);
  const c = ctx.fake.ch(CH.ht);
  c.connected = false;
  c.state = { connected: false, temperature: 99, humidity: 99 };
  const before = ctx.gladys.fake.states.length;
  await until(ctx, () => ctx.fake.count('GET /api/v3/channels') >= 2, 'next read', {
    step: 10_000,
  });
  await idle(ctx);
  const after = ctx.gladys.fake.states.slice(before);
  assert.ok(!after.some((s) => s.device_feature_external_id.includes(`:${CH.ht}:`)));
  const badge = ctx.gladys.fake.transports.findLast((b) =>
    b.device_external_id.endsWith(`:${CH.ht}`),
  );
  assert.equal(badge.degraded, true);
  assert.match(statusText(ctx), /1 offline/);
});

test('reads at the interval, never sooner after a restart (time kept in /data)', async (t) => {
  const ctx = await online(t);
  assert.equal(ctx.fake.count('GET /api/v3/channels'), 1);
  await ctx.clock.advance(59_000);
  assert.equal(ctx.fake.count('GET /api/v3/channels'), 1);
  await until(ctx, () => ctx.fake.count('GET /api/v3/channels') === 2, 'second read', {
    step: 500,
  });
  // A restart 10 s after a read: the first read waits for the rest of the interval.
  const kept = { ...ctx.store.data, lastReadAt: ctx.clock.now() - 10_000 };
  const again = await setup(t, { memory: kept, connect: true });
  await again.clock.advance(1000);
  await pause(300);
  assert.equal(again.fake.count('GET /api/v3/channels'), 0);
});

test('a token refused (401 JSON): kept as a mark, no read tried again; another token lifts it', async (t) => {
  const ctx = await online(t);
  ctx.fake.tokens.delete(TOKEN);
  await until(ctx, () => ctx.app.blocked, 'refused', { step: 10_000 });
  const mark = ctx.store.data.refused;
  assert.equal(mark.mark, tokenMark(mark.salt, TOKEN));
  const asked = ctx.fake.requests.length;
  await ctx.clock.advance(3_600_000);
  assert.equal(ctx.fake.requests.length, asked, 'never tried alone');
  assert.match(statusText(ctx), /refused the token/);
  // Never the secret in /data, the logs nor the status.
  for (const text of [JSON.stringify(ctx.store.data), ctx.logs.join('\n'), statusText(ctx)]) {
    assert.ok(!text.includes(SECRET_PART));
  }
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, token: OTHER_TOKEN });
  await until(ctx, () => ctx.app.online, 'online again', { step: 1000 });
  assert.equal(ctx.store.data.refused, null);
  assert.ok(ctx.hosts.includes('svr2.supla.test:443'), 'the new token goes to its own server');
});

test('a 401 that is not JSON (a proxy) and a 403 are never a refusal', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = () => ({ status: 401, body: '<html>login</html>' });
  await until(ctx, () => ctx.fake.count('GET /api/v3/channels') >= 2, 'read', { step: 10_000 });
  await idle(ctx);
  assert.equal(ctx.app.blocked, false);
  ctx.fake.replyFor = undefined;
  ctx.fake.forbid.add('list');
  await until(ctx, () => ctx.app.lastError?.kind === 'forbidden', '403', { step: 30_000 });
  assert.equal(ctx.app.blocked, false);
  assert.equal(ctx.store.data.refused, null);
  assert.match(statusText(ctx), /scope is missing/);
});

test('a 429 pauses the reads (Retry-After, kept in /data), then they come back', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = () => ({ status: 429, body: {}, headers: { 'retry-after': '600' } });
  await until(ctx, () => ctx.app.paused(), 'paused', { step: 10_000 });
  assert.ok(ctx.store.data.pausedUntil > ctx.clock.now() + 500_000);
  ctx.fake.replyFor = undefined;
  const asked = ctx.fake.count('GET /api/v3/channels');
  await ctx.clock.advance(500_000);
  assert.equal(ctx.fake.count('GET /api/v3/channels'), asked, 'nothing during the pause');
  await until(ctx, () => ctx.app.online, 'back', { step: 20_000 });
});

test('the quota nearly used: the reads wait for its reset', async (t) => {
  const ctx = await online(t, { server: { quota: { limit: 1000, remaining: 6, resetInS: 900 } } });
  assert.ok(ctx.app.quotaWaitLeft() > 800_000);
  const asked = ctx.fake.count('GET /api/v3/channels');
  await ctx.clock.advance(600_000);
  assert.equal(ctx.fake.count('GET /api/v3/channels'), asked);
  assert.match(statusText(ctx), /quota of this account is nearly used/);
});

test('getConfig() failing in connected: tried again, spaced, the status says so; then reads', async (t) => {
  let fail = 0;
  const ctx = await setup(t, {
    getConfig: async () => {
      if (fail > 0) {
        fail -= 1;
        throw new Error('gladys busy');
      }
      return ctx.raw;
    },
    connect: false,
  });
  await within(ctx.gladys.connect(), 'connect');
  await until(ctx, () => ctx.app.online, 'online');
  // A reconnection (the handler of 'connected') whose getConfig fails twice.
  fail = 2;
  await within(
    ctx.app.connectedWith(() => ctx.gladys.getConfig()),
    'connected',
  );
  assert.match(statusText(ctx), /did not give the configuration: tried again in 5 s/);
  await ctx.clock.advance(5000);
  await until(ctx, () => /tried again in 15 s/.test(statusText(ctx)), 'second failure');
  await ctx.clock.advance(15_000);
  await until(ctx, () => /Connected/.test(statusText(ctx)), 'connected again', { step: 1000 });
  assert.equal(fail, 0);
});

test('/data unreadable is not empty: never written over, read again, the reads go on', async (t) => {
  const store = memoryStore({ lastReadAt: 1 });
  store.failLoad = true;
  const ctx = await setup(t, { store });
  await until(ctx, () => ctx.app.online, 'online', { step: 1000 });
  assert.equal(store.saves, 0);
  assert.match(statusText(ctx), /\/data is unreadable/);
  store.failLoad = false;
  await until(ctx, () => ctx.app.memoryState === 'loaded', 'read later', { step: 5000 });
});

test('a value refused by the sensor (-275 °C) is never published', async (t) => {
  const ctx = await setup(t, { connect: false });
  ctx.fake.ch(CH.thermo).state.temperature = -275;
  await ctx.gladys.connect();
  await until(ctx, () => ctx.app.online, 'online');
  await idle(ctx);
  assert.equal(stateOf(ctx, CH.thermo, 'temperature'), undefined);
});

test('after a restart: a refused token or a pause kept in /data holds the first read', async (t) => {
  const clock = testClock();
  const salt = '0123456789abcdef';
  const refused = await setup(t, {
    clock,
    memory: { refused: { salt, mark: tokenMark(salt, TOKEN) } },
  });
  await refused.clock.advance(120_000);
  await pause(300);
  assert.equal(refused.fake.requests.length, 0);
  assert.match(statusText(refused), /refused the token/);
  const clock2 = testClock();
  const paused = await setup(t, {
    clock: clock2,
    memory: { pausedUntil: clock2.now() + 600_000 },
  });
  await paused.clock.advance(1000);
  await pause(300);
  assert.equal(paused.fake.requests.length, 0);
  assert.match(statusText(paused), /asked to wait/);
});

test('a reconnection never sends values read too long ago again', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = () => 'drop';
  await until(ctx, () => !ctx.app.online, 'read failed', { step: 10_000 });
  await ctx.clock.advance(200_000);
  const before = ctx.gladys.fake.states.length;
  await within(
    ctx.app.connectedWith(async () => ctx.raw),
    'reconnection',
  );
  assert.equal(ctx.gladys.fake.states.length, before);
});

test('a kept Turn off dated in the future (clock moved back) is dropped from /data', () => {
  const now = Date.UTC(2026, 0, 1);
  const m = normalizeMemory(
    { pendingStops: { 4: { at: now + 60_000, resends: 0 }, 5: { at: now - 1000, resends: 1 } } },
    now,
  );
  assert.deepEqual(m.pendingStops, { 5: { at: now - 1000, resends: 1 } });
});

test('a token saved by the user is tried once even when the mark of a refused one matches', async (t) => {
  const clock = testClock();
  const salt = '0123456789abcdef';
  const ctx = await setup(t, {
    clock,
    memory: { refused: { salt, mark: tokenMark(salt, TOKEN) } },
  });
  await ctx.clock.advance(120_000);
  await pause(200);
  assert.equal(ctx.fake.requests.length, 0);
  assert.equal(ctx.app.blocked, true);
  await within(ctx.gladys.fake.configUpdated({ ...ctx.raw }), 'saved');
  await until(ctx, () => ctx.app.online, 'online', { step: 1000 });
  assert.equal(ctx.app.blocked, false);
  assert.equal(ctx.store.data.refused, null);
});

test('another token read at a reconnection (no save) clears the refusal kept in /data', async (t) => {
  const ctx = await online(t);
  ctx.app.refuseToken(TOKEN);
  assert.ok(ctx.app.memory.refused);
  await within(
    ctx.app.connectedWith(async () => ({ ...ctx.raw, token: OTHER_TOKEN })),
    'reconnected',
  );
  assert.equal(ctx.app.memory.refused, null);
  await until(ctx, () => ctx.app.online, 'online', { step: 1000 });
});
