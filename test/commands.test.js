// -----------------------------------------------------------------------------
// The commands: protective ones (Turn off, Stop, Close) never blocked; Turn on
// of a relay, Open of a gate or garage door and of a door lock behind options
// off by default; every other one decided on a fresh read, checked again
// right before its first byte, acked within 3.5 s, done only once a later read
// shows it; a Turn off kept and sent again by the reads.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from '../src/store.js';
import { testClock } from './kit/clock.mjs';
import { CH, channel } from './helpers/fakeSupla.js';
import {
  ack,
  allCreated,
  created,
  online,
  statusText,
  until,
  waitFor,
  within,
} from './helpers/setup.js';

const actions = (ctx, id) => ctx.fake.actions.filter((a) => id === undefined || a.id === id);
const PATCH = (ctx, id) => ctx.fake.patches(id).length;

test('the sensitive commands are off by default: refused, nothing read nor sent', async (t) => {
  const ctx = await online(t);
  const asked = ctx.fake.requests.length;
  for (const [id, key, value, text] of [
    [CH.relay, 'power', 1, /Turning a relay on is off/],
    [CH.gate, 'gate_open', 1, /Gates and garage doors are off/],
    [CH.garage, 'garage_open', 1, /Gates and garage doors are off/],
    [CH.garage, 'garage_close', 1, /Gates and garage doors are off/],
    [CH.lock, 'unlock', 1, /Opening doors is off/],
  ]) {
    const res = await ack(ctx, ctx.press(id, key, value));
    assert.equal(res.success, false, key);
    assert.match(JSON.stringify(res), text, key);
  }
  assert.equal(ctx.fake.requests.length, asked);
});

test('the protective ones go with every option off: Turn off a relay, Close a gate, Stop a shutter', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.relay).state.on = true;
  ctx.fake.ch(CH.gate).state.hi = false;
  for (const [id, key, value] of [
    [CH.relay, 'power', 0],
    [CH.gate, 'gate_close', 1],
    [CH.shutter, 'shutter_state', 0],
  ]) {
    const res = await ack(ctx, ctx.press(id, key, value));
    assert.equal(res.success, true, key);
  }
  assert.deepEqual(
    actions(ctx).map((a) => [a.id, a.action]),
    [
      [CH.relay, 'TURN_OFF'],
      [CH.gate, 'CLOSE'],
      [CH.shutter, 'STOP'],
    ],
  );
  // No read before a protective action.
  const firstPatch = ctx.fake.requests.findIndex((r) => r.method === 'PATCH');
  assert.equal(ctx.fake.requests[firstPatch - 1].path, '/api/v3/channels');
});

test('protective ones go during a 429 pause, with the quota spent, the token refused, the loop reading', async (t) => {
  const ctx = await online(t);
  ctx.app.pauseEnd = ctx.clock.monotonic() + 3_600_000;
  ctx.app.quota = { limit: 1000, remaining: 0, at: ctx.clock.monotonic() };
  ctx.app.quotaEnd = ctx.clock.monotonic() + 3_600_000;
  ctx.app.blocked = true;
  ctx.app.reading = true;
  for (const [id, key, value] of [
    [CH.dimmer, 'power', 0],
    [CH.gate, 'gate_close', 1],
    [CH.shutter, 'shutter_state', 0],
  ]) {
    const res = await ack(ctx, ctx.press(id, key, value));
    assert.equal(res.success, true, key);
  }
  assert.equal(PATCH(ctx), 3);
  // A non protective one is refused meanwhile, nothing sent.
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.equal(PATCH(ctx), 3);
});

test('a pause (429) alone holds a non protective command: refused, nothing sent', async (t) => {
  const ctx = await online(t);
  ctx.app.pauseEnd = ctx.clock.monotonic() + 600_000;
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /asked to wait/);
  assert.equal(PATCH(ctx), 0);
});

test('a Turn off that did not reach SUPLA is tried again within its budget', async (t) => {
  const ctx = await online(t);
  let n = 0;
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' && n++ === 0 ? 'drop' : undefined);
  const res = await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  assert.equal(res.success, true);
  assert.equal(PATCH(ctx, CH.dimmer), 2);
});

test('a Close sent without an answer is never sent again (one more impulse could open the gate)', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'silent' : undefined);
  const res = await ack(ctx, ctx.press(CH.gate, 'gate_close', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /without confirmation/);
  assert.equal(PATCH(ctx, CH.gate), 1);
});

test('a Close whose connection drops after leaving is never sent again', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  const res = await ack(ctx, ctx.press(CH.gate, 'gate_close', 1));
  assert.equal(res.success, false);
  assert.equal(PATCH(ctx, CH.gate), 1);
  // A Stop is harmless twice: tried again.
  await ack(ctx, ctx.press(CH.shutter, 'shutter_state', 0));
  assert.ok(PATCH(ctx, CH.shutter) > 1);
});

test('a Turn off not taken is kept in /data and sent again by the reads until read off', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  const res = await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /without confirmation: kept and sent again/);
  assert.ok(ctx.store.data.pendingStops[String(CH.dimmer)]);
  const sent = PATCH(ctx, CH.dimmer);
  ctx.fake.replyFor = undefined;
  await until(ctx, () => actions(ctx, CH.dimmer).length === 1, 'sent again by a read', {
    step: 5000,
  });
  assert.equal(PATCH(ctx, CH.dimmer), sent + 1);
  await until(ctx, () => !ctx.store.data.pendingStops[String(CH.dimmer)], 'read off', {
    step: 5000,
  });
});

test('a Turn off kept is sent again 3 times at most, one attempt per read', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  const first = PATCH(ctx, CH.dimmer);
  await until(ctx, () => !ctx.store.data.pendingStops[String(CH.dimmer)], 'given up', {
    step: 20_000,
    timeout: 8000,
  });
  assert.equal(PATCH(ctx, CH.dimmer), first + 3);
  await ctx.clock.advance(600_000);
  assert.equal(PATCH(ctx, CH.dimmer), first + 3);
});

test('a Turn off kept in /data is sent after a restart on the first read showing on', async (t) => {
  const clock = testClock();
  const ctx = await online(t, {
    clock,
    memory: { pendingStops: { [CH.dimmer]: { at: clock.now() - 5000, resends: 0 } } },
  });
  await waitFor(() => actions(ctx, CH.dimmer).length === 1, 'sent');
  assert.equal(actions(ctx, CH.dimmer)[0].action, 'TURN_OFF');
});

test('a newer command of the channel that left cancels the Turn off kept', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  ctx.fake.replyFor = undefined;
  ctx.fake.ch(CH.dimmer).state.on = false;
  const res = await ack(ctx, ctx.press(CH.dimmer, 'power', 1));
  assert.equal(res.success, true);
  assert.equal(ctx.store.data.pendingStops[String(CH.dimmer)], undefined);
});

test('a stop arriving during a command cancels it: nothing emitted before the stop leaves after it', async (t) => {
  const ctx = await online(t);
  ctx.fake.latencyMs = (r) => (r.method === 'GET' && r.path.endsWith(`/${CH.light}`) ? 400 : 0);
  const on = ctx.press(CH.light, 'power', 1);
  await waitFor(() => ctx.fake.requests.some((r) => r.path.endsWith(`/${CH.light}`)), 'read');
  const off = await ack(ctx, ctx.press(CH.light, 'power', 0), 0);
  assert.equal(off.success, true);
  const res = await ack(ctx, on);
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /A stop of this channel/);
  assert.deepEqual(
    actions(ctx, CH.light).map((a) => a.action),
    ['TURN_OFF'],
  );
});

test('Turn on a relay with its option: fresh read, sent, confirmed by a later read', async (t) => {
  const ctx = await online(t, { config: { allow_relays: true } });
  const res = await ack(ctx, ctx.press(CH.relay, 'power', 1));
  assert.equal(res.success, true);
  const patch = ctx.fake.requests.find((r) => r.method === 'PATCH');
  const read = ctx.fake.requests.findLast(
    (r) => r.path === `/api/v3/channels/${CH.relay}` && r.method === 'GET' && r.at < patch.at,
  );
  assert.ok(read, 'read before sending');
  assert.deepEqual(JSON.parse(patch.body), { action: 'TURN_ON' });
  await until(ctx, () => /Turn on: done, the channel reads so/.test(statusText(ctx)), 'done', {
    step: 1000,
  });
});

test('an option turned off during the read: nothing sent', async (t) => {
  const ctx = await online(t, { config: { allow_relays: true } });
  ctx.fake.latencyMs = (r) => (r.method === 'GET' && r.path.endsWith(`/${CH.relay}`) ? 400 : 0);
  const pending = ctx.press(CH.relay, 'power', 1);
  await waitFor(() => ctx.fake.requests.some((r) => r.path.endsWith(`/${CH.relay}`)), 'read');
  await within(ctx.gladys.fake.configUpdated({ ...ctx.raw, allow_relays: false }), 'saved');
  const res = await ack(ctx, pending);
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /Turning a relay on is off/);
  assert.equal(PATCH(ctx), 0);
});

test('Open a gate with its option; refused for 30 s after a Close of it', async (t) => {
  const ctx = await online(t, { config: { allow_open_gates: true } });
  assert.equal((await ack(ctx, ctx.press(CH.gate, 'gate_open', 1))).success, true);
  assert.equal(actions(ctx, CH.gate)[0].action, 'OPEN');
  await waitFor(() => ctx.fake.ch(CH.gate).state.hi === false, 'opened');
  assert.equal((await ack(ctx, ctx.press(CH.gate, 'gate_close', 1))).success, true);
  assert.ok(ctx.store.data.closeGuards[String(CH.gate)]);
  await waitFor(() => ctx.fake.ch(CH.gate).state.hi === true, 'closed');
  ctx.fake.ch(CH.gate).state.hi = false;
  const res = await ack(ctx, ctx.press(CH.gate, 'gate_open', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /closed less than 30 s ago/);
  assert.equal(actions(ctx, CH.gate).length, 2);
  await ctx.clock.advance(31_000);
  assert.equal((await ack(ctx, ctx.press(CH.gate, 'gate_open', 1))).success, true);
});

test('the close guard survives a restart (in /data)', async (t) => {
  const ctx = await online(t, {
    config: { allow_open_gates: true },
    memory: { closeGuards: { [CH.gate]: { until: Date.now() + 20_000 } } },
  });
  ctx.fake.ch(CH.gate).state.hi = false;
  const res = await ack(ctx, ctx.press(CH.gate, 'gate_open', 1));
  assert.equal(res.success, false);
  assert.equal(PATCH(ctx), 0);
});

test('a garage door: Open and Close both need the option; a door lock its own', async (t) => {
  const ctx = await online(t, { config: { allow_open_gates: true, allow_open_doors: true } });
  assert.equal((await ack(ctx, ctx.press(CH.garage, 'garage_open', 1))).success, true);
  await waitFor(() => ctx.fake.ch(CH.garage).state.hi === false, 'opened');
  assert.equal((await ack(ctx, ctx.press(CH.garage, 'garage_close', 1))).success, true);
  assert.equal((await ack(ctx, ctx.press(CH.lock, 'unlock', 1))).success, true);
  assert.deepEqual(
    actions(ctx).map((a) => [a.id, a.action]),
    [
      [CH.garage, 'OPEN'],
      [CH.garage, 'CLOSE'],
      [CH.lock, 'OPEN'],
    ],
  );
});

test('a button takes a press only; never a 0, a text or a decimal', async (t) => {
  const ctx = await online(t, { config: { allow_open_gates: true, allow_open_doors: true } });
  for (const value of [0, 2, 'open', 1.5]) {
    const res = await ack(ctx, ctx.press(CH.lock, 'unlock', value));
    assert.equal(res.success, false, String(value));
  }
  for (const value of [0, 'x']) {
    const res = await ack(ctx, ctx.press(CH.gate, 'gate_close', value));
    assert.equal(res.success, false, String(value));
  }
  assert.equal(PATCH(ctx), 0);
});

test('values bounded: brightness 0-100 and integer, color 24 bits, position mapped to % shut', async (t) => {
  const ctx = await online(t);
  for (const value of [150, -1, 50.5, 'abc']) {
    const res = await ack(ctx, ctx.press(CH.dimmer, 'brightness', value));
    assert.equal(res.success, false, String(value));
  }
  assert.equal((await ack(ctx, ctx.press(CH.dimmer, 'brightness', '60'))).success, true);
  assert.equal((await ack(ctx, ctx.press(CH.rgb, 'brightness', 80))).success, true);
  assert.equal((await ack(ctx, ctx.press(CH.rgb, 'color', 0x00ff00))).success, true);
  assert.equal((await ack(ctx, ctx.press(CH.rgb, 'color', 0x1000000))).success, false);
  assert.equal((await ack(ctx, ctx.press(CH.shutter, 'position', 20))).success, true);
  assert.equal((await ack(ctx, ctx.press(CH.shutter, 'position', 101))).success, false);
  assert.deepEqual(
    actions(ctx).map(({ id, action, ...params }) => [id, action, params]),
    [
      [CH.dimmer, 'SET_RGBW_PARAMETERS', { brightness: 60 }],
      [CH.rgb, 'SET_RGBW_PARAMETERS', { color_brightness: 80 }],
      [CH.rgb, 'SET_RGBW_PARAMETERS', { color: 0x00ff00 }],
      [CH.shutter, 'SHUT_PARTIALLY', { percentage: 80 }],
    ],
  );
});

test('already as asked: nothing sent; a channel offline or of another function: refused', async (t) => {
  const ctx = await online(t, { config: { allow_relays: true } });
  const res = await ack(ctx, ctx.press(CH.dimmer, 'power', 1));
  assert.equal(res.success, true);
  assert.equal(PATCH(ctx), 0);
  const light = ctx.fake.ch(CH.light);
  light.connected = false;
  light.state.connected = false;
  const off = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.match(JSON.stringify(off), /offline/);
  // Turning it off still goes (protective).
  assert.equal((await ack(ctx, ctx.press(CH.light, 'power', 0))).success, true);
  ctx.fake.ch(CH.relay).function.name = 'THERMOMETER';
  const changed = await ack(ctx, ctx.press(CH.relay, 'power', 1));
  assert.match(JSON.stringify(changed), /function of this channel changed/);
  assert.deepEqual(
    actions(ctx).map((a) => a.action),
    ['TURN_OFF'],
  );
});

test('a refusal of SUPLA (400) and a missing execute scope (403): nothing done, said so', async (t) => {
  const ctx = await online(t);
  ctx.fake.forbid.add('execute');
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /execute actions/);
  const stop = await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  assert.equal(stop.success, false);
  assert.equal(ctx.store.data.pendingStops[String(CH.dimmer)], undefined, 'not kept');
  // The reads go on.
  assert.equal(ctx.app.paused(), false);
  assert.equal(ctx.app.blocked, false);
});

test('a scene on 5 slow lights: all 5 done; one in 5xx does not stop the others', async (t) => {
  const ids = [20, 21, 22, 23, 24];
  const devices = [...allCreated(), ...ids.map((id) => created(id, 'light'))];
  const ctx = await online(t, {
    devices,
    server: {
      channels: [...ids.map((id) => channel(id, 'LIGHTSWITCH', { on: false }))],
      latencyMs: (r) => (r.method === 'GET' && r.path !== '/api/v3/channels' ? 700 : 0),
    },
  });
  ctx.fake.replyFor = (r) =>
    r.method === 'PATCH' && r.path.endsWith('/22') ? { status: 503, body: {} } : undefined;
  const results = await ack(ctx, Promise.all(ids.map((id) => ctx.press(id, 'power', 1))), 10);
  assert.deepEqual(
    results.map((r) => r.success),
    [true, true, false, true, true],
  );
  assert.deepEqual(
    actions(ctx)
      .map((a) => a.id)
      .sort(),
    [20, 21, 23, 24],
  );
  assert.equal(ctx.app.paused(), false);
});

test('/data failing never blocks a protective action', async (t) => {
  const store = memoryStore();
  store.failSave = true;
  const ctx = await online(t, { store });
  const res = await ack(ctx, ctx.press(CH.gate, 'gate_close', 1));
  assert.equal(res.success, true);
  store.hang = true;
  assert.equal((await ack(ctx, ctx.press(CH.dimmer, 'power', 0))).success, true);
  store.hang = false;
  store.failSave = false;
});
