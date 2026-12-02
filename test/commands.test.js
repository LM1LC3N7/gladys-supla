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
import { CH, OTHER_TOKEN, channel } from './helpers/fakeSupla.js';
import {
  ack,
  allCreated,
  created,
  idle,
  online,
  statusText,
  until,
  waitFor,
  within,
} from './helpers/setup.js';

const actions = (ctx, id) => ctx.fake.actions.filter((a) => id === undefined || a.id === id);
const PATCH = (ctx, id) => ctx.fake.patches(id).length;
const kept = (ctx, id) => ctx.app.memory.pendingStops[String(id)];

/**
 * Runs `hook(action, id)` right before the first byte of each action (inside
 * beforeSend, before the app's own checks): the moment a TLS handshake ends.
 */
function beforeFirstByte(ctx, hook) {
  const make = ctx.app.newClient.bind(ctx.app);
  ctx.app.newClient = (...args) => {
    const c = make(...args);
    const execute = c.execute;
    c.execute = (id, action, params, o = {}) =>
      execute(id, action, params, {
        ...o,
        beforeSend: () => {
          hook(action, id);
          o.beforeSend?.();
        },
      });
    return c;
  };
  ctx.app.client?.close();
  ctx.app.client = null;
}

/** A Turn off that never leaves (the network fails before its first byte). */
const turnOffNeverLeaves = (ctx) =>
  beforeFirstByte(ctx, (action) => {
    if (action === 'TURN_OFF') throw new Error('network down');
  });

/** A list read that leaves now and answers 300 ms (real) later. */
async function slowListRead(ctx) {
  ctx.fake.latencyMs = (r) => (r.path === '/api/v3/channels' ? 300 : 0);
  const n = ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length;
  await ctx.clock.advance(60_000);
  await waitFor(
    () => ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length > n,
    'the list read left',
  );
  await ctx.clock.advance(10);
}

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
  // A garage door Close refused at once: no close guard, no connection opened.
  assert.equal(ctx.app.memory.closeGuards[String(CH.garage)], undefined);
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
  await ctx.clock.advance(25_000);
  const still = await ack(ctx, ctx.press(CH.gate, 'gate_open', 1));
  assert.equal(still.success, false, 'still refused at 25 s');
  assert.equal(actions(ctx, CH.gate).length, 2);
  await ctx.clock.advance(6_000);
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

test('a newer command answered 429, 4xx or a redirection never cancels the Turn off kept; a 2xx does', async (t) => {
  const ctx = await online(t);
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  assert.ok(kept(ctx, CH.dimmer));
  let level = 70;
  for (const answer of [
    { status: 429, body: { status: 429, message: 'Too many' }, headers: { 'retry-after': '1' } },
    { status: 400, body: { status: 400, message: 'no' } },
    { status: 302, body: '', headers: { location: 'https://elsewhere.test/' } },
  ]) {
    ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? answer : undefined);
    ctx.app.pauseEnd = -Infinity;
    const res = await ack(ctx, ctx.press(CH.dimmer, 'brightness', (level += 1)));
    assert.equal(res.success, false, `${answer.status} ${JSON.stringify(res)}`);
    assert.ok(kept(ctx, CH.dimmer), `kept after ${answer.status}`);
  }
  ctx.app.pauseEnd = -Infinity;
  ctx.fake.replyFor = undefined;
  assert.equal((await ack(ctx, ctx.press(CH.dimmer, 'brightness', 60))).success, true);
  assert.equal(kept(ctx, CH.dimmer), undefined);
});

test('a Turn off arriving after a newer command left stays kept when that command is taken', async (t) => {
  const ctx = await online(t);
  turnOffNeverLeaves(ctx);
  ctx.fake.latencyMs = (r) => (r.method === 'PATCH' ? 400 : 0);
  const dim = ctx.press(CH.dimmer, 'brightness', 37);
  await waitFor(() => ctx.fake.requests.some((r) => r.method === 'PATCH'), 'the command left');
  await ctx.clock.advance(10);
  const off = await ack(ctx, ctx.press(CH.dimmer, 'power', 0));
  assert.equal(off.success, false);
  assert.equal((await ack(ctx, dim, 0)).success, true);
  assert.ok(kept(ctx, CH.dimmer), 'the Turn off arrived after the command left');
});

test('a list read that left before the Turn off arrived never drops it (read off)', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = false;
  turnOffNeverLeaves(ctx);
  await slowListRead(ctx);
  await ack(ctx, ctx.press(CH.light, 'power', 0));
  await idle(ctx);
  assert.ok(kept(ctx, CH.light), 'kept: that read left before it');
  ctx.fake.latencyMs = 0;
  await ctx.clock.advance(60_000);
  await idle(ctx);
  assert.equal(kept(ctx, CH.light), undefined, 'a later read shows it off');
});

test('a list read that left before the Turn off arrived never sends it again (read on)', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = true;
  let tries = 0;
  beforeFirstByte(ctx, (action) => {
    if (action !== 'TURN_OFF') return;
    tries += 1;
    throw new Error('network down');
  });
  await slowListRead(ctx);
  await ack(ctx, ctx.press(CH.light, 'power', 0));
  const first = tries;
  await idle(ctx);
  assert.equal(kept(ctx, CH.light).resends, 0);
  assert.equal(tries, first, 'not sent again by an older read');
});

test('a follow-up read that left before the Turn off arrived never drops it', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = false;
  assert.equal((await ack(ctx, ctx.press(CH.light, 'power', 1))).success, true);
  light.state.on = false; // not applied yet: the follow-up reads it off
  turnOffNeverLeaves(ctx);
  let seen = 0;
  const seenOff = ctx.app.seenOff.bind(ctx.app);
  ctx.app.seenOff = (c, leftAt) => {
    if (c.id === String(CH.light)) seen += 1;
    return seenOff(c, leftAt);
  };
  ctx.fake.latencyMs = (r) => (r.path === `/api/v3/channels/${CH.light}` ? 300 : 0);
  const n = ctx.fake.requests.length;
  await ctx.clock.advance(3000);
  await waitFor(
    () => ctx.fake.requests.slice(n).some((r) => r.path === `/api/v3/channels/${CH.light}`),
    'the follow-up left',
  );
  await ctx.clock.advance(10);
  await ack(ctx, ctx.press(CH.light, 'power', 0));
  await waitFor(() => seen > 0, 'the follow-up answered');
  assert.ok(kept(ctx, CH.light));
});

test('a Turn off kept, once read off, is never sent again when the SUPLA app turns the light on', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = true;
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  await ack(ctx, ctx.press(CH.light, 'power', 0));
  ctx.fake.replyFor = undefined;
  light.state.on = false; // applied after all
  await until(ctx, () => !kept(ctx, CH.light), 'read off', { step: 1000 });
  light.state.on = true; // the SUPLA app
  const sent = PATCH(ctx, CH.light);
  for (let i = 0; i < 3; i += 1) {
    await ctx.clock.advance(61_000);
    await idle(ctx);
  }
  assert.equal(PATCH(ctx, CH.light), sent);
});

/** PATCH answered 202 without being applied (the light stays as it reads). */
const takenNotApplied = (r) => (r.method === 'PATCH' ? { status: 202, body: '' } : undefined);

test('a Turn off taken (2xx) is never sent again: read on next, a turning on by someone else is accepted once', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = true;
  ctx.fake.replyFor = takenNotApplied; // or the SUPLA app turns it on before any read
  const res = await ack(ctx, ctx.press(CH.light, 'power', 0));
  assert.equal(res.success, true);
  assert.equal(kept(ctx, CH.light).acked, true);
  const sent = PATCH(ctx, CH.light);
  await until(ctx, () => !kept(ctx, CH.light), 'accepted', { step: 1000 });
  for (let i = 0; i < 4; i += 1) {
    await ctx.clock.advance(61_000);
    await idle(ctx);
  }
  assert.equal(PATCH(ctx, CH.light), sent, 'never sent again');
  assert.match(
    statusText(ctx),
    /reads on again \(turned on by the SUPLA app or a switch\?\): accepted, not sent again/,
  );
  assert.equal(ctx.logs.filter((l) => /turned on again elsewhere/.test(l)).length, 1, 'said once');
  assert.ok(!ctx.store.data.pendingStops[String(CH.light)]);
});

test('a Turn off sent again and taken (2xx) is not sent a third time when it reads on', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = true;
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  await ack(ctx, ctx.press(CH.light, 'power', 0));
  const first = PATCH(ctx, CH.light);
  ctx.fake.replyFor = takenNotApplied;
  await until(ctx, () => PATCH(ctx, CH.light) === first + 1, 'sent again', { step: 5000 });
  await until(ctx, () => !kept(ctx, CH.light), 'accepted', { step: 5000 });
  await ctx.clock.advance(600_000);
  await idle(ctx);
  assert.equal(PATCH(ctx, CH.light), first + 1);
});

test('a Turn off without a 2xx (5xx, 429) stays kept and is sent again while it reads on', async (t) => {
  for (const status of [503, 429]) {
    const ctx = await online(t);
    const light = ctx.fake.ch(CH.light);
    light.state.on = true;
    ctx.fake.replyFor = (r) =>
      r.method === 'PATCH'
        ? { status, headers: { 'retry-after': '1' }, body: { status, message: 'busy' } }
        : undefined;
    await ack(ctx, ctx.press(CH.light, 'power', 0));
    assert.ok(kept(ctx, CH.light), `kept after ${status}`);
    assert.notEqual(kept(ctx, CH.light).acked, true);
    ctx.fake.replyFor = undefined;
    await until(ctx, () => actions(ctx, CH.light).length === 1, `sent again after ${status}`, {
      step: 5000,
      timeout: 8000,
    });
  }
});

test('a read that left before the 2xx of the Turn off never accepts it as turned on elsewhere', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = true;
  ctx.fake.replyFor = takenNotApplied;
  ctx.fake.latencyMs = (r) =>
    r.method === 'PATCH' ? 200 : r.path === '/api/v3/channels' ? 500 : 0;
  const press = ctx.press(CH.light, 'power', 0);
  await waitFor(() => ctx.fake.patches(CH.light).length > 0, 'the Turn off left');
  const n = ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length;
  await ctx.clock.advance(60_000);
  await waitFor(
    () => ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length > n,
    'the list read left',
  );
  assert.equal((await ack(ctx, press)).success, true);
  await idle(ctx);
  assert.ok(kept(ctx, CH.light), 'that read left before the answer: not decided on');
  ctx.fake.latencyMs = 0;
  await ctx.clock.advance(60_000);
  await idle(ctx);
  assert.equal(kept(ctx, CH.light), undefined);
});

test('a Turn off taken (2xx) and kept in /data is not sent after a restart when it reads on', async (t) => {
  const clock = testClock();
  const ctx = await online(t, {
    clock,
    memory: {
      pendingStops: { [CH.dimmer]: { at: clock.now() - 5000, resends: 0, acked: true } },
    },
  });
  await until(ctx, () => !kept(ctx, CH.dimmer), 'accepted', { step: 1000 });
  assert.equal(actions(ctx, CH.dimmer).length, 0);
});

test('the 2xx of an older Turn off never marks a newer one not answered', async (t) => {
  const ctx = await online(t);
  const light = ctx.fake.ch(CH.light);
  light.state.on = true;
  let n = 0;
  ctx.fake.latencyMs = (r) => {
    if (r.method !== 'PATCH') return 0;
    r.nth = ++n;
    return r.nth === 1 ? 300 : 0;
  };
  ctx.fake.replyFor = (r) =>
    r.method !== 'PATCH' ? undefined : r.nth === 1 ? { status: 202, body: '' } : 'drop';
  const older = ctx.press(CH.light, 'power', 0);
  await waitFor(() => n === 1, 'the older left');
  const newer = ctx.press(CH.light, 'power', 0);
  await ack(ctx, older);
  await ack(ctx, newer);
  assert.ok(kept(ctx, CH.light));
  assert.notEqual(kept(ctx, CH.light).acked, true);
});

test('an option turned off as the connection of the send comes up: nothing sent', async (t) => {
  const ctx = await online(t, { config: { allow_relays: true } });
  beforeFirstByte(ctx, (action) => {
    if (action === 'TURN_ON') ctx.app.config = { ...ctx.app.config, allowRelays: false };
  });
  const res = await ack(ctx, ctx.press(CH.relay, 'power', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /Turning a relay on is off/);
  assert.equal(PATCH(ctx), 0);
});

test('a new session as the connection of the send comes up: nothing sent', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = false;
  beforeFirstByte(ctx, (action) => {
    if (action === 'TURN_ON') ctx.app.generation += 1;
  });
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.equal(PATCH(ctx), 0);
});

test('the gate option turned off as a garage door Close connects: nothing sent', async (t) => {
  const ctx = await online(t, { config: { allow_open_gates: true } });
  ctx.fake.ch(CH.garage).state.hi = false;
  beforeFirstByte(ctx, (action) => {
    if (action === 'CLOSE') ctx.app.config = { ...ctx.app.config, allowOpenGates: false };
  });
  const res = await ack(ctx, ctx.press(CH.garage, 'garage_close', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /Gates and garage doors are off/);
  assert.equal(PATCH(ctx), 0);
});

test('a garage door Close that may have left is never sent again (up-and-over door)', async (t) => {
  const ctx = await online(t, { config: { allow_open_gates: true } });
  ctx.fake.ch(CH.garage).state.hi = false;
  ctx.fake.replyFor = (r) => (r.method === 'PATCH' ? 'drop' : undefined);
  const res = await ack(ctx, ctx.press(CH.garage, 'garage_close', 1));
  assert.equal(res.success, false);
  assert.equal(PATCH(ctx, CH.garage), 1);
});

test('a Close in flight is not cut by a new session (another token saved)', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.gate).state.hi = false;
  ctx.fake.latencyMs = (r) => (r.method === 'PATCH' ? 400 : 0);
  const close = ctx.press(CH.gate, 'gate_close', 1);
  await waitFor(() => PATCH(ctx, CH.gate) === 1, 'the Close left');
  await within(ctx.gladys.fake.configUpdated({ ...ctx.raw, token: OTHER_TOKEN }), 'saved');
  const res = await ack(ctx, close, 0);
  assert.equal(res.success, true);
  assert.equal(PATCH(ctx, CH.gate), 1);
});

test('the quota nearly used alone refuses a command: nothing sent', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = false;
  ctx.app.quota = { limit: 1000, remaining: 3, at: ctx.clock.monotonic() };
  ctx.app.quotaEnd = ctx.clock.monotonic() + 600_000;
  const asked = ctx.fake.requests.length;
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /quota/i);
  assert.equal(ctx.fake.requests.length, asked);
});

test('a refused token alone refuses a command: nothing sent', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = false;
  ctx.app.blocked = true;
  const asked = ctx.fake.requests.length;
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.match(JSON.stringify(res), /refused the token/);
  assert.equal(ctx.fake.requests.length, asked);
});

test('a 401 JSON on a command refuses neither the token nor the reads', async (t) => {
  const ctx = await online(t);
  ctx.fake.ch(CH.light).state.on = false;
  ctx.fake.replyFor = (r) =>
    r.method === 'PATCH'
      ? { status: 401, body: { error: 'invalid_grant', error_description: 'expired' } }
      : undefined;
  const res = await ack(ctx, ctx.press(CH.light, 'power', 1));
  assert.equal(res.success, false);
  assert.equal(ctx.app.blocked, false);
  assert.equal(ctx.app.memory.refused, null);
  ctx.fake.replyFor = undefined;
  const reads = ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length;
  await ctx.clock.advance(61_000);
  await idle(ctx);
  assert.ok(ctx.fake.requests.filter((r) => r.path === '/api/v3/channels').length > reads);
  assert.equal(ctx.app.online, true);
});
