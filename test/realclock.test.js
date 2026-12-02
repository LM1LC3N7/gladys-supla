// -----------------------------------------------------------------------------
// The real clock against the simulated SUPLA Cloud: the period of the reads
// measured (60 times faster, wide margins: a timer is late under load, never
// early), commands acked within the 3.5 s budget when SUPLA never answers, and
// nothing left running after shutdown. The app is stopped in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { SuplaApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { CH, TOKEN, fakeSupla } from './helpers/fakeSupla.js';
import { allCreated, waitFor, within } from './helpers/setup.js';

async function start(t, { speed = 60, config = {} } = {}) {
  const fake = await fakeSupla();
  t.after(() => fake.close());
  const clock = realClock({ speed });
  t.after(() => clock.close());
  const raw = { token: TOKEN, poll_interval: 60, ...config };
  const devices = allCreated();
  const gladys = createFakeGladys({ config: raw, devices });
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const app = new SuplaApp({
    gladys,
    logger,
    store: memoryStore(),
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
    resolveOrigin: () => fake.origin,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  const press = (id, key, value = 1) => {
    const d = devices.find((x) => x.external_id.endsWith(`:${id}`));
    return gladys.fake.setValue(d, { external_id: `${d.external_id}:${key}` }, value);
  };
  return { fake, clock, gladys, app, press };
}

test('real clock x60: the reads come at the interval (60 s), measured', async (t) => {
  const { clock, gladys, app } = await start(t);
  const spy = spyOn(app, 'tick', clock);
  t.after(() => spy.restore());
  await within(gladys.connect(), 'connect');
  const gaps = await measurePeriod(spy, { count: 4, period: 60_000, timeoutMs: 20_000 });
  assert.equal(gaps.length, 3);
});

test('real clock: a Close SUPLA never answers is acked within 3.5 s, sent once', async (t) => {
  const { fake, gladys, app, press } = await start(t, { speed: 1 });
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online, 'online', 6000);
  fake.replyFor = (r) => (r.method === 'PATCH' ? 'silent' : undefined);
  const started = performance.now();
  const res = await within(press(CH.gate, 'gate_close'), 'ack');
  const took = performance.now() - started;
  assert.equal(res.success, false);
  assert.ok(took < 3600, `acked after ${Math.round(took)} ms`);
  assert.equal(fake.count('PATCH'), 1);
});

test('real clock: a Turn on whose read is slow is acked within 3.5 s, nothing sent late', async (t) => {
  const { fake, gladys, app, press } = await start(t, { speed: 1 });
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online, 'online', 6000);
  fake.latencyMs = (r) => (r.method === 'GET' && r.path.endsWith(`/${CH.light}`) ? 3000 : 0);
  const started = performance.now();
  const res = await within(press(CH.light, 'power', 1), 'ack');
  assert.ok(performance.now() - started < 3600);
  assert.equal(res.success, false);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(fake.count('PATCH'), 0);
});

test('real clock: stop() leaves no timer: no request after shutdown', async (t) => {
  const { fake, gladys, app, clock } = await start(t);
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online, 'online', 6000);
  await app.shutdown();
  const asked = fake.requests.length;
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(fake.requests.length, asked);
  assert.ok(clock.timersSet > 0);
});
