// -----------------------------------------------------------------------------
// The integration: one SUPLA Cloud account read through its API v3 with a
// personal access token, on the server that issued it.
//
// Reads: the channel list (state and connection included), at the interval
// (60 s by default, 30-3600), never sooner after a restart (time kept in
// /data), never during a pause (429 / 5xx, growing, 1 min to 6 h, kept in
// /data) nor while the quota of the account is nearly used.
//
// Commands, per channel, one at a time:
//   - protective ones (Turn off a light or a relay, Stop a shutter, Close a
//     gate) are never blocked by an option, a pause, the quota, a read or a
//     command in progress: they leave at once on a connection of their own,
//     tried again within their budget when they did not reach SUPLA (a Close
//     only when it surely did not leave: one more impulse could open the gate
//     again). A Turn off is kept (in /data) and sent again by the next reads,
//     3 times at most, until the channel reads off; a newer command of that
//     channel answered 2xx by SUPLA cancels it. They use a signal of their
//     own, cut only when the container stops (never by a new session). A Close of a garage door needs the gate
//     option too (an up-and-over door moves on one impulse, whatever it is).
//   - every other one is decided on a read of the channel made after the
//     click (function, connection, state), checked again right before its
//     first byte (option, newer stop, guard, pause, deadline), and acked
//     within 3.5 s; "done" only once a later read shows it.
// Turning a relay on, opening a gate or a garage door and opening a door lock
// each need their option, off by default. Thermostats are not handled.
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { SuplaError, createApi } from './api.js';
import { normalizeConfig, sameConfig, sameSession } from './config.js';
import { FEATURES as F, LIMITS, PRESSED, TIMINGS } from './constants.js';
import { buildDevice, idsOf, keysOf, parseExternalId } from './devices.js';
import { T, word } from './i18n.js';
import { emptyMemory, fileStore, newSalt, normalizeMemory, tokenMark } from './store.js';

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/** A command refused before anything was sent (or with its exact outcome). */
export class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'Refusal';
    this.code = code;
  }
}

/** 429 or 5xx: every path but the protective ones waits. */
export const pausing = (err) => err?.kind === 'rate' || err?.kind === 'server';

/** A strict integer of a command (a number, or a text of digits): else undefined. */
export function intOf(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : undefined;
  if (typeof value === 'string' && /^-?\d{1,9}$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

/** The protective actions (never blocked), by feature key and value. */
function protectiveOf(key, value) {
  if (key === F.POWER && value === 0) return 'TURN_OFF';
  if (key === F.SHUTTER_STATE && value === 0) return 'STOP';
  if ((key === F.GATE_CLOSE || key === F.GARAGE_CLOSE) && value === PRESSED) return 'CLOSE';
  return undefined;
}

/**
 * What a command of a feature sends on a channel of a kind: { action, params,
 * option, wanted (state -> true when done; undefined: cannot be confirmed) },
 * or a refusal code. Every value is bounded here.
 */
export function planOf(kind, key, value) {
  const keys = keysOf(kind);
  if (!keys.has(key)) return { refuse: 'functionChanged' };
  switch (key) {
    case F.POWER:
      if (value === 1) {
        return {
          action: 'TURN_ON',
          params: {},
          option: kind === 'relay' ? 'allowRelays' : null,
          wanted: (s) => s.on === true,
        };
      }
      if (value === 0) {
        return { action: 'TURN_OFF', params: {}, option: null, wanted: (s) => s.on === false };
      }
      return { refuse: 'badValue' };
    case F.BRIGHTNESS: {
      if (value === undefined || value < 0 || value > 100) return { refuse: 'badValue' };
      const params = kind === 'rgb' ? { color_brightness: value } : { brightness: value };
      return {
        action: 'SET_RGBW_PARAMETERS',
        params,
        option: null,
        wanted: (s) => s.brightness === value,
      };
    }
    case F.COLOR:
      if (value === undefined || value < 0 || value > 0xffffff) return { refuse: 'badValue' };
      return {
        action: 'SET_RGBW_PARAMETERS',
        params: { color: value },
        option: null,
        wanted: (s) => s.color === value,
      };
    case F.SHUTTER_STATE:
      if (value === 1)
        return { action: 'REVEAL', params: {}, option: null, wanted: (s) => s.shut === 0 };
      if (value === -1)
        return { action: 'SHUT', params: {}, option: null, wanted: (s) => s.shut === 100 };
      if (value === 0) return { action: 'STOP', params: {}, option: null, wanted: undefined };
      return { refuse: 'badValue' };
    case F.POSITION: {
      if (value === undefined || value < 0 || value > 100) return { refuse: 'badValue' };
      // Gladys gives the % open; SUPLA takes the % shut.
      const shut = 100 - value;
      return {
        action: 'SHUT_PARTIALLY',
        params: { percentage: shut },
        option: null,
        wanted: (s) => s.shut !== undefined && Math.abs(s.shut - shut) <= 2,
      };
    }
    case F.GATE_OPEN:
    case F.GARAGE_OPEN:
      if (value !== PRESSED) return { refuse: 'badValue' };
      return {
        action: 'OPEN',
        params: {},
        option: 'allowOpenGates',
        wanted: (s) => s.closed === false,
      };
    case F.GATE_CLOSE:
    case F.GARAGE_CLOSE:
      if (value !== PRESSED) return { refuse: 'badValue' };
      return {
        action: 'CLOSE',
        params: {},
        option: key === F.GARAGE_CLOSE ? 'allowOpenGates' : null,
        wanted: (s) => s.closed === true,
      };
    case F.UNLOCK:
      if (value !== PRESSED) return { refuse: 'badValue' };
      return { action: 'OPEN', params: {}, option: 'allowOpenDoors', wanted: undefined };
    default:
      return { refuse: 'readOnly' };
  }
}

const OPTION_REFUSAL = {
  allowRelays: 'relaysOff',
  allowOpenGates: 'gatesOff',
  allowOpenDoors: 'doorsOff',
};

/** The origin of the server a token names (the tests give their own). */
const defaultOrigin = (server) => ({ host: server.hostname, port: server.port });

export class SuplaApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'supla' }),
    store = fileStore(),
    now = Date.now,
    mono = () => performance.now(),
    timers = globalThis,
    resolveOrigin = defaultOrigin,
    request,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.mono = mono;
    this.timers = timers;
    this.resolveOrigin = resolveOrigin;
    this.request = request;
    this.raw = {};
    this.config = normalizeConfig();
    this.memory = emptyMemory();
    /** 'unloaded' | 'loaded' | 'unreadable' */
    this.memoryState = 'unloaded';
    this.generation = 0;
    this.started = false;
    this.closed = false;
    this.connectSeq = 0;
    this.configFailures = 0;
    this.configTimer = undefined;
    this.memoryTimer = undefined;
    // Session (reset at each start).
    this.client = null;
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    /** 403s in a row on the channel list (scope missing): spaced, doubling. */
    this.forbiddenRun = 0;
    this.reading = false;
    this.readTimer = undefined;
    this.lastReadMono = -Infinity;
    this.blocked = false;
    this.lastToken = undefined;
    this.pauseEnd = -Infinity;
    this.pauses = 0;
    /** The last quota headers: { limit, remaining, resetIn, at (mono) }. */
    this.quota = undefined;
    this.quotaEnd = -Infinity;
    // What was read: id -> { id, name, fn, kind, connected, state, readAt (mono) }.
    this.channels = new Map();
    this.skipped = 0;
    this.overflow = false;
    // Commands, per channel.
    /** id -> { busy, epoch, stopping } */
    this.commands = new Map();
    /** id -> end (mono) of the close guard */
    this.guards = new Map();
    /** id -> time (mono) a Turn off of that channel last left */
    this.stopSent = new Map();
    /** id -> time (mono) a Turn off of that channel last arrived (kept ones of /data: before this run) */
    this.stopArrived = new Map();
    /** id -> time (mono) SUPLA last answered 2xx to the kept Turn off of that channel */
    this.stopAcked = new Map();
    /** The protective actions: cut only when the container stops (never by a new session). */
    this.protectAbort = new AbortController();
    this.followUps = new Set();
    this.unconfirmed = new Set();
    this.note = undefined;
    // Gladys side.
    this.created = new Set();
    this.discoveredKey = undefined;
    this.transports = new Map();
    this.lastStatus = undefined;
    this.published = new Map();
    this.stateWindow = [];
    this.stateCursor = 0;
    // Buttons of the configuration screen.
    this.lastTest = undefined;
    this.lastAttemptSaved = -Infinity;
  }

  /** A timer of the app: never armed for an endless, a NaN or a negative delay. */
  later(ms, fn) {
    const delay = Number.isFinite(ms) ? clamp(ms, 0, TIMINGS.rateLimitMax) : TIMINGS.retryMax;
    return this.timers.setTimeout(fn, delay);
  }

  /** A real wait of the app (its own timers), bounded. */
  sleep(ms) {
    return new Promise((resolve) => this.later(ms, resolve));
  }

  // --- /data ---------------------------------------------------------------------

  /** A promise bounded in time: a slow /data never holds what waits on it. */
  bounded(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = this.later(ms, () => reject(new Error('timed out')));
      Promise.resolve(promise).then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          this.timers.clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  /** One read of /data at a time (a slow one is waited for by the next try). */
  readStore() {
    if (!this.loading) {
      this.loading = Promise.resolve()
        .then(() => this.store.load())
        .finally(() => {
          this.loading = undefined;
        });
    }
    return this.loading;
  }

  async loadMemory() {
    if (this.memoryState !== 'unloaded') return;
    try {
      const raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      if (this.memoryState !== 'unloaded') return;
      this.memory = normalizeMemory(raw, this.now());
      this.memoryState = 'loaded';
    } catch (err) {
      if (this.memoryState !== 'unloaded') return;
      // Unreadable is not empty: nothing is written over it; read again every
      // 10 s (one read at a time), the start goes on meanwhile.
      this.memoryState = 'unreadable';
      this.logger.warn(`SUPLA: /data unreadable (${err?.message ?? 'error'}): read again in 10 s`);
      this.armMemoryRetry();
    }
    this.memoryTimes();
  }

  /** The pause, the last read and the close guards kept in /data, applied to the clocks of this run. */
  memoryTimes() {
    const now = this.now();
    const mono = this.mono();
    const left = (this.memory.pausedUntil ?? 0) - now;
    if (left > 0) {
      this.pauseEnd = Math.max(this.pauseEnd, mono + Math.min(left, TIMINGS.rateLimitMax));
    }
    // Written at most once a minute: it may have been up to a minute later than kept.
    if (this.memory.lastReadAt !== null) {
      const ago = Math.max(0, now - this.memory.lastReadAt - TIMINGS.attemptWriteEvery);
      this.lastReadMono = Math.max(this.lastReadMono, mono - ago);
    }
    for (const [id, guard] of Object.entries(this.memory.closeGuards)) {
      if (guard.until > now) {
        const end = mono + Math.min(guard.until - now, TIMINGS.closeGuard);
        this.guards.set(id, Math.max(this.guards.get(id) ?? -Infinity, end));
      }
    }
  }

  armMemoryRetry() {
    if (this.memoryTimer !== undefined || this.closed) return;
    this.memoryTimer = this.later(TIMINGS.dataRetry, async () => {
      this.memoryTimer = undefined;
      if (this.memoryState !== 'unreadable' || this.closed) return;
      let raw;
      try {
        raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      } catch {
        this.armMemoryRetry();
        return;
      }
      if (this.memoryState !== 'unreadable' || this.closed) return;
      this.adoptLateMemory(raw);
    });
  }

  /** /data read at last: what this run decided meanwhile wins. */
  adoptLateMemory(raw) {
    const late = normalizeMemory(raw, this.now());
    const mine = this.memory;
    if (mine.refused) late.refused = mine.refused;
    late.pausedUntil = Math.max(late.pausedUntil ?? 0, mine.pausedUntil ?? 0) || null;
    late.lastReadAt = Math.max(late.lastReadAt ?? 0, mine.lastReadAt ?? 0) || null;
    for (const [id, guard] of Object.entries(mine.closeGuards)) {
      if (!late.closeGuards[id] || guard.until > late.closeGuards[id].until) {
        late.closeGuards[id] = guard;
      }
    }
    for (const [id, stop] of Object.entries(mine.pendingStops)) {
      if (!late.pendingStops[id] || stop.at > late.pendingStops[id].at) {
        late.pendingStops[id] = stop;
      }
    }
    this.memory = late;
    this.memoryState = 'loaded';
    this.memoryTimes();
    this.logger.info('SUPLA: /data read');
    this.saveSoon().catch(() => {});
    if (!this.blocked && this.refusalKept()) {
      this.blocked = true;
      this.online = false;
    }
    this.background(this.showStatus());
  }

  /**
   * Writes /data in the background (never awaited on a command path). While
   * /data is unreadable, nothing is written over it: what this run decided
   * stays in memory and is merged once it is read.
   */
  saveSoon() {
    if (this.memoryState !== 'loaded') return Promise.reject(new Error('/data unreadable'));
    const write = Promise.resolve(this.store.save(this.memory));
    write.catch((err) => this.logger.warn(`SUPLA: writing /data failed (${err?.message})`));
    return write;
  }

  /** Writes /data and waits for it, bounded. */
  async saveNow(ms = TIMINGS.dataWait) {
    if (this.memoryState !== 'loaded') throw new Error('/data unreadable');
    await this.bounded(this.store.save(this.memory), ms);
  }

  // --- Lifecycle -----------------------------------------------------------------

  /**
   * Connected to Gladys (the first time and after every reconnection): the
   * configuration is read; when that fails, it is tried again, spaced (5 s,
   * 15 s, 30 s, then every minute), without end, the status saying so.
   */
  async connectedWith(getConfig) {
    const seq = ++this.connectSeq;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (seq !== this.connectSeq || this.closed) return;
      const wait =
        TIMINGS.configRetry[Math.min(this.configFailures, TIMINGS.configRetry.length - 1)];
      this.configFailures += 1;
      this.logger.warn(
        `SUPLA: reading the configuration failed (${err?.message ?? 'error'}); next try in ${Math.round(wait / 1000)} s`,
      );
      this.lastStatus = undefined;
      await this.setStatus(false, T.configUnread(Math.round(wait / 1000)));
      if (seq !== this.connectSeq || this.closed) return;
      this.configTimer = this.later(wait, () => {
        this.configTimer = undefined;
        this.connectedWith(getConfig).catch(() => this.logger.error('SUPLA: start failed'));
      });
      return;
    }
    // A configuration saved by the user while getConfig() ran is newer: it wins.
    if (seq !== this.connectSeq || this.closed) return;
    this.configFailures = 0;
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    await this.applyConfig(raw);
  }

  async configUpdated(raw = {}) {
    // Newer than any getConfig() in flight, and than its retry.
    this.connectSeq += 1;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    // Saved by the user: a token is always tried once, even when the 16-bit
    // mark of a refused one matches it (one chance in 65,536 for another token).
    if (!this.started) {
      this.started = true;
      await this.start(raw, { fresh: true });
      return;
    }
    if (this.blocked && !normalizeConfig(raw).error) {
      await this.start(raw, { fresh: true });
      return;
    }
    await this.applyConfig(raw, { fresh: true });
  }

  /**
   * The same configuration keeps the session; options only keep it too (an
   * option turned off takes effect at once, even during a read or a command);
   * another token starts again.
   */
  async applyConfig(raw, { fresh = false } = {}) {
    const next = normalizeConfig(raw);
    if (sameConfig(next, this.config)) {
      this.raw = { ...(raw ?? {}) };
      // Gladys may have restarted: what it keeps in memory only is sent again
      // (status, Discovery, badges), never an old value as a new one.
      this.lastStatus = undefined;
      this.discoveredKey = undefined;
      this.transports.clear();
      this.published.clear();
      this.gladys.forgetPublishedStates?.();
      this.refreshCreated();
      await this.publishDiscovery();
      await this.publishStates();
      await this.showStatus();
      await this.publishTransports();
      return;
    }
    if (sameSession(next, this.config)) {
      // Options only (actions, language, interval): set before any wait.
      this.raw = { ...(raw ?? {}) };
      this.config = next;
      this.discoveredKey = undefined;
      if (this.online && !this.reading) {
        const interval = this.readInterval();
        this.scheduleRead(
          this.generation,
          clamp(this.lastReadMono + interval - this.mono(), 0, interval),
        );
      }
      await this.publishDiscovery();
      await this.showStatus();
      return;
    }
    this.logger.info('SUPLA: configuration changed, starting again');
    await this.start(raw, { fresh });
  }

  /**
   * A new session. The first read is `tick`'s to time: never sooner than the
   * interval after the last read (this run, or /data after a restart), nor
   * during a pause; another token reads at once.
   */
  async start(raw = {}, { fresh = false } = {}) {
    this.stop();
    const generation = this.generation;
    this.raw = { ...(raw ?? {}) };
    this.config = normalizeConfig(raw);
    await this.loadMemory();
    if (!this.current(generation)) return;
    const c = this.config;
    const tokenChanged =
      c.token !== '' && this.lastToken !== undefined && this.lastToken !== c.token;
    if (c.token) this.lastToken = c.token;
    if (fresh && c.token && this.memory.refused) {
      // Saved by the user: tried once (a refusal again marks it again).
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
    if (tokenChanged) {
      // Another token (maybe another account or server): nothing of the old one is kept.
      this.lastReadMono = -Infinity;
      this.channels.clear();
      this.skipped = 0;
      this.overflow = false;
      this.quota = undefined;
      this.quotaEnd = -Infinity;
      this.forbiddenRun = 0;
      if (this.memory.refused) {
        this.memory.refused = null;
        this.saveSoon().catch(() => {});
      }
    }
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    this.lastStatus = undefined;
    this.discoveredKey = undefined;
    this.transports.clear();
    this.refreshCreated();
    this.blocked = this.refusalKept();
    if (c.error) {
      await this.showStatus();
      return;
    }
    await this.publishDiscovery();
    await this.showStatus();
    if (!this.current(generation)) return;
    this.scheduleRead(generation, 0);
  }

  /** The reads and the timers of this run end. */
  stop({ shutdown = false } = {}) {
    this.generation += 1;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    for (const timer of this.followUps) this.timers.clearTimeout(timer);
    this.followUps.clear();
    this.unconfirmed.clear();
    this.abort.abort();
    this.client?.close();
    this.client = null;
    this.online = false;
    this.reading = false;
    if (shutdown) {
      this.closed = true;
      this.protectAbort.abort();
      this.timers.clearTimeout(this.configTimer);
      this.timers.clearTimeout(this.memoryTimer);
      this.memoryTimer = undefined;
      this.configTimer = undefined;
    }
  }

  /** The container stops: everything ends; /data keeps the last state (bounded wait). */
  async shutdown() {
    this.stop({ shutdown: true });
    if (this.memoryState === 'loaded') await this.saveNow().catch(() => {});
  }

  current(generation) {
    return generation === this.generation && !this.closed;
  }

  pauseLeft() {
    return Math.max(0, this.pauseEnd - this.mono());
  }

  paused() {
    return this.pauseLeft() > 0;
  }

  // --- Token, refusal, quota ---------------------------------------------------------

  refusalKept() {
    const r = this.memory.refused;
    const token = this.config.token;
    if (!r || !token) return false;
    return tokenMark(r.salt, token) === r.mark;
  }

  /** The token was refused (401 of SUPLA Cloud on the channel list): kept, never tried alone. */
  refuseToken(token) {
    if (token !== this.config.token || this.blocked) return;
    this.blocked = true;
    this.logger.warn('SUPLA: the token was refused; waiting for a new one or the Test button');
    const salt = newSalt();
    this.memory.refused = { salt, mark: tokenMark(salt, token) };
    this.saveSoon().catch(() => {});
  }

  clearRefusal() {
    this.blocked = false;
    if (this.memory.refused) {
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
  }

  /**
   * The quota headers of an answer: at most 10 requests left, the periodic
   * reads wait until SUPLA frees some (its reset against its own Date, 1 min
   * to 1 h).
   */
  noteQuota(quota, token) {
    if (this.closed || token !== this.config.token) return;
    const at = this.mono();
    this.quota = { ...quota, at };
    if (quota.remaining !== undefined && quota.remaining <= LIMITS.quotaFloor) {
      const wait = clamp(
        quota.resetIn ?? TIMINGS.quotaWaitMin,
        TIMINGS.quotaWaitMin,
        TIMINGS.quotaWaitMax,
      );
      this.quotaEnd = Math.max(this.quotaEnd, at + wait);
    }
  }

  quotaWaitLeft() {
    return Math.max(0, this.quotaEnd - this.mono());
  }

  /** The quota is used up for a command (it needs a read and a send). */
  quotaSpent() {
    const q = this.quota;
    return (
      this.quotaWaitLeft() > 0 &&
      q?.remaining !== undefined &&
      q.remaining <= LIMITS.quotaCommandFloor
    );
  }

  /** A client of this session (token and server frozen). */
  sessionClient() {
    if (!this.client) this.client = this.newClient(this.abort.signal);
    return this.client;
  }

  newClient(signal, config = this.config) {
    const { token } = config;
    return createApi({
      token,
      origin: this.resolveOrigin(config.server),
      signal,
      request: this.request,
      onQuota: (quota) => this.noteQuota(quota, token),
    });
  }

  // --- Reading -------------------------------------------------------------------

  readInterval() {
    return this.config.pollInterval * 1000;
  }

  scheduleRead(generation, ms) {
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = this.later(ms, () => {
      this.readTimer = undefined;
      if (this.current(generation)) {
        this.tick(generation).catch((err) => this.logger.error(`SUPLA loop: ${err?.message}`));
      }
    });
  }

  /** Records the time of a read before it leaves (in /data at most once a minute). */
  noteAttempt() {
    const now = this.mono();
    this.lastReadMono = now;
    if (this.memoryState !== 'loaded') return;
    if (now - this.lastAttemptSaved < TIMINGS.attemptWriteEvery) return;
    this.lastAttemptSaved = now;
    this.memory.lastReadAt = this.now();
    this.saveSoon().catch(() => {});
  }

  /** Why no read can leave now (nothing sent), or undefined. */
  readBlocker() {
    if (this.config.error) return 'config';
    if (this.blocked) return 'token';
    return undefined;
  }

  async tick(generation) {
    if (!this.current(generation) || this.reading) return;
    if (this.readBlocker()) {
      this.online = false;
      await this.showStatus();
      await this.publishTransports();
      return;
    }
    if (this.paused()) {
      await this.showStatus();
      this.scheduleRead(generation, this.pauseLeft());
      return;
    }
    if (this.quotaWaitLeft() > 0) {
      await this.showStatus();
      this.scheduleRead(generation, this.quotaWaitLeft());
      return;
    }
    // Never sooner than the interval after the last read, whoever made it.
    const early = this.lastReadMono + this.readInterval() - this.mono();
    if (early > 0) {
      this.scheduleRead(generation, early);
      return;
    }
    this.reading = true;
    const client = this.sessionClient();
    this.noteAttempt();
    const leftAt = this.mono();
    try {
      const list = await client.channels();
      if (!this.current(generation)) return;
      this.takeChannels(list, leftAt);
      this.pauses = 0;
      this.forbiddenRun = 0;
      await this.takeRead();
      if (!this.current(generation)) return;
      await this.resendStops(generation, leftAt);
    } catch (err) {
      if (this.current(generation)) await this.fail(generation, err, client.token);
      return;
    } finally {
      if (this.current(generation)) this.reading = false;
    }
    if (!this.current(generation)) return;
    this.scheduleRead(generation, this.readInterval());
  }

  /** A channel list read: it replaces the last one (`leftAt`: when its request left). */
  takeChannels(list, leftAt) {
    const next = new Map();
    for (const c of list.items) {
      next.set(c.id, { ...c, readAt: this.mono(), leftAt });
      this.seenOff(c, leftAt);
    }
    this.channels = next;
    this.skipped = list.skipped;
    this.overflow = list.overflow;
  }

  /** A read (by the loop or the Test button): online, Discovery, states, status. */
  async takeRead() {
    const wasOnline = this.online;
    this.online = true;
    this.failures = 0;
    this.lastError = undefined;
    if (!wasOnline) this.logger.info('SUPLA: connected');
    await this.publishDiscovery();
    await this.publishStates();
    await this.showStatus();
    await this.publishTransports();
  }

  retryDelay(err) {
    if (pausing(err)) {
      const quotaReset = err?.kind === 'rate' ? this.quota?.resetIn : undefined;
      const grown = TIMINGS.rateLimitMin * 2 ** Math.max(0, this.pauses - 1);
      return clamp(
        Math.max(err.retryAfter ?? quotaReset ?? 0, grown),
        TIMINGS.rateLimitMin,
        TIMINGS.rateLimitMax,
      );
    }
    if (err?.kind === 'forbidden') {
      return clamp(
        this.readInterval() * 2 ** this.forbiddenRun,
        this.readInterval(),
        TIMINGS.forbiddenMax,
      );
    }
    const backoff = Math.min(
      TIMINGS.retryMax,
      TIMINGS.retryMin * 2 ** Math.max(0, this.failures - 1),
    );
    return Math.max(backoff, this.readInterval());
  }

  /** A 429 or a 5xx: every path but the protective ones waits (bounded, growing, kept in /data). */
  pause(err) {
    this.pauses += 1;
    const delay = this.retryDelay(err);
    this.pauseEnd = Math.max(this.pauseEnd, this.mono() + delay);
    this.memory.pausedUntil = Math.max(this.memory.pausedUntil ?? 0, this.now() + delay);
    this.saveSoon().catch(() => {});
    return delay;
  }

  async fail(generation, err, token) {
    this.online = false;
    this.lastError = err;
    // A 401 answered as JSON by SUPLA Cloud on the channel list: the token is refused.
    if (err?.kind === 'unauth' && err.envelope) {
      this.refuseToken(token);
      if (this.readBlocker()) {
        await this.showStatus();
        await this.publishTransports();
        return;
      }
    }
    this.failures += 1;
    let delay;
    if (pausing(err)) delay = this.pause(err);
    else {
      delay = this.retryDelay(err);
      if (err?.kind === 'forbidden') this.forbiddenRun += 1;
    }
    if (err instanceof SuplaError) {
      this.logger.warn(`SUPLA: ${err.message} (next read in ${Math.round(delay / 1000)} s)`);
    } else {
      this.logger.error('SUPLA: unexpected failure', err);
    }
    await this.showStatus();
    await this.publishTransports();
    if (this.current(generation)) this.scheduleRead(generation, delay);
  }

  /**
   * A request that failed on a side path (command, follow-up): a 429 pauses
   * (the quota of the account is shared); a 5xx fails that command only, it
   * never stops the commands of the other channels.
   */
  sideError(err) {
    if (err?.kind === 'rate') this.pause(err);
  }

  // --- Discovery, states, badges, status ------------------------------------------

  devices() {
    const language = this.config.language;
    return [...this.channels.values()].map((c) => buildDevice(this.gladys, c, { language }));
  }

  async publishDiscovery() {
    if (this.config.error || this.closed) return;
    const devices = this.devices();
    if (devices.length === 0 && !this.online) return;
    const key = JSON.stringify(devices);
    if (key === this.discoveredKey) return;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.discoveredKey = key;
    } catch (err) {
      this.logger.warn(`SUPLA: publishing the Discovery failed (${err?.message})`);
    }
  }

  /**
   * The values of the last reads for the created features; never a stale value
   * as new: a channel offline, unknown or read too long ago publishes nothing.
   */
  collectStates() {
    const states = [];
    const add = (id, value) => {
      if (value === undefined || value === null || !this.created.has(id)) return;
      if (typeof value === 'number' && Number.isFinite(value)) {
        states.push({ device_feature_external_id: id, state: value });
      }
    };
    const now = this.mono();
    const bit = (b) => (b === true ? 1 : b === false ? 0 : undefined);
    for (const c of this.channels.values()) {
      if (c.connected !== true || now - c.readAt > this.readInterval() + 60_000) continue;
      const ids = idsOf(this.gladys, c.id);
      const keys = keysOf(c.kind);
      const s = c.state;
      if (keys.has(F.TEMPERATURE)) add(ids.feature(F.TEMPERATURE), s.temperature);
      if (keys.has(F.HUMIDITY)) add(ids.feature(F.HUMIDITY), s.humidity);
      if (keys.has(F.PRESSURE)) add(ids.feature(F.PRESSURE), s.pressure);
      if (keys.has(F.CLOSED)) add(ids.feature(F.CLOSED), bit(s.closed));
      if (keys.has(F.POWER)) add(ids.feature(F.POWER), bit(s.on));
      if (keys.has(F.BRIGHTNESS)) add(ids.feature(F.BRIGHTNESS), s.brightness);
      if (keys.has(F.COLOR)) add(ids.feature(F.COLOR), s.color);
      if (keys.has(F.POSITION)) {
        add(ids.feature(F.POSITION), s.shut === undefined ? undefined : 100 - s.shut);
      }
    }
    return states;
  }

  /**
   * Only what changed (or an unchanged value older than 30 min), within 240
   * states a minute; what does not fit goes at the next read, in turn.
   */
  async publishStates() {
    if (this.config.error || this.closed) return;
    const now = this.mono();
    const key = (s) => `s:${s.state}`;
    const all = this.collectStates().filter((s) => {
      const last = this.published.get(s.device_feature_external_id);
      return !last || last.key !== key(s) || now - last.at >= TIMINGS.stateHeartbeat;
    });
    if (all.length === 0) return;
    this.stateWindow = this.stateWindow.filter((t) => now - t < 60_000);
    const room = LIMITS.statesPerMinute - this.stateWindow.length;
    if (room <= 0) return;
    const start = this.stateCursor % all.length;
    const states = [...all.slice(start), ...all.slice(0, start)].slice(0, room);
    this.stateCursor = start + states.length;
    for (const s of states) {
      this.stateWindow.push(now);
      this.published.set(s.device_feature_external_id, { key: key(s), at: now });
    }
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: TIMINGS.stateHeartbeat });
    } catch (err) {
      for (const s of states) this.published.delete(s.device_feature_external_id);
      this.logger.warn(`SUPLA: sending the states failed (${err?.message})`);
    }
  }

  /** The badge of each created device: unreachable while SUPLA Cloud is not read. */
  async publishTransports() {
    if (this.config.error || this.closed) return;
    const out = [];
    for (const device of this.gladys.devices ?? []) {
      const parsed = parseExternalId(this.gladys, device?.external_id);
      if (!parsed || parsed.feature !== null) continue;
      const c = this.channels.get(parsed.id);
      let badge = { transport: DEVICE_TRANSPORTS.CLOUD };
      if (!this.online) badge = { transport: DEVICE_TRANSPORTS.UNREACHABLE };
      else if (!c) {
        badge = { transport: DEVICE_TRANSPORTS.CLOUD, degraded: true, message: T.badge.missing };
      } else if (c.connected !== true) {
        badge = { transport: DEVICE_TRANSPORTS.CLOUD, degraded: true, message: T.badge.offline };
      } else if (this.unconfirmed.has(parsed.id)) {
        badge = {
          transport: DEVICE_TRANSPORTS.CLOUD,
          degraded: true,
          message: T.badge.unconfirmed,
        };
      }
      const key = JSON.stringify(badge);
      if (this.transports.get(device.external_id) === key) continue;
      this.transports.set(device.external_id, key);
      out.push({ external_id: device.external_id, ...badge });
    }
    if (out.length === 0) return;
    await this.gladys
      .publishTransports(out)
      .catch((err) => this.logger.warn(`SUPLA: badges failed (${err?.message})`));
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`SUPLA: setConnectionStatus failed (${err?.message})`));
  }

  /** The status from what is known now (one text, bounded). */
  statusText() {
    const c = this.config;
    const parts = [];
    let connected = false;
    if (c.error) parts.push(T.configError(c.error));
    else if (this.blocked) parts.push(T.tokenRefused);
    else if (this.paused()) parts.push(T.paused(Math.ceil(this.pauseLeft() / 60_000)));
    else if (this.online) {
      connected = true;
      const list = [...this.channels.values()];
      parts.push(
        T.connected({
          channels: list.length,
          offline: list.filter((x) => x.connected !== true).length,
          interval: c.pollInterval,
        }),
      );
      if (this.skipped > 0) parts.push(T.skipped(this.skipped));
      if (this.overflow) parts.push(T.overflow);
    } else if (this.lastError?.kind === 'forbidden') parts.push(T.forbidden);
    else if (this.lastError) parts.push(T.failure(this.lastError));
    else parts.push(T.connecting);
    if (!c.error && !this.blocked && this.quotaWaitLeft() > 0) {
      parts.push(T.quotaWait(Math.ceil(this.quotaWaitLeft() / 60_000)));
    }
    if (this.note && this.mono() - this.note.at < TIMINGS.noteKeep) parts.push(this.note.text);
    if (this.memoryState === 'unreadable') parts.push(T.dataUnreadable);
    return { connected, message: T.join(parts) };
  }

  async showStatus() {
    if (this.closed) return;
    const { connected, message } = this.statusText();
    await this.setStatus(connected, message);
  }

  /** A promise not awaited: its failure is logged. */
  background(promise) {
    promise?.catch?.((err) => this.logger.warn(`SUPLA: ${err?.message}`));
  }

  // --- Devices created by the user -------------------------------------------------

  refreshCreated() {
    this.created = new Set(
      (this.gladys.devices ?? []).flatMap((d) => (d.features ?? []).map((f) => f.external_id)),
    );
  }

  /**
   * A device created (or updated): the SDK forgot its values, so they are sent
   * again, from the last reads only while they are recent (never an old value as new).
   */
  async deviceCreated(device) {
    this.refreshCreated();
    for (const f of device?.features ?? []) {
      this.created.add(f.external_id);
      this.published.delete(f.external_id);
    }
    if (device?.external_id) this.transports.delete(device.external_id);
    if (this.online) await this.publishStates();
    await this.publishTransports();
  }

  async deviceDeleted(device) {
    this.refreshCreated();
    if (device?.external_id) this.transports.delete(device.external_id);
  }

  /** The Scan button: the Discovery again; never a read sooner than the interval after the last one. */
  async scan() {
    this.discoveredKey = undefined;
    await this.publishDiscovery();
    const generation = this.generation;
    if (this.reading || this.mono() - this.lastReadMono < this.readInterval()) return;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    await this.tick(generation);
  }

  // --- Commands --------------------------------------------------------------------

  refusal(code, ...args) {
    const text = T.denied[code];
    return new Refusal(
      code,
      word(typeof text === 'function' ? text(...args) : text, this.config.language),
    );
  }

  /** The result of a command, kept in the status for 10 min (setValue's answer reaches no one). */
  noteResult(text) {
    this.note = { text, at: this.mono() };
    this.background(this.showStatus());
    this.background(this.publishTransports());
  }

  channelCommand(id) {
    let state = this.commands.get(id);
    if (!state) {
      state = { busy: false, epoch: 0, stopping: 0 };
      this.commands.set(id, state);
    }
    return state;
  }

  guardLeft(id) {
    return Math.max(0, (this.guards.get(id) ?? -Infinity) - this.mono());
  }

  async setValue(_device, feature, value) {
    // The deadline counts from the arrival of the command, before any wait.
    const received = this.mono();
    const parsed = parseExternalId(this.gladys, feature?.external_id);
    if (!parsed || parsed.feature === null) throw this.refusal('unknown');
    const n = intOf(value);
    const protective = protectiveOf(parsed.feature, n);
    if (protective) return this.protect(parsed.id, parsed.feature, protective, received);
    return this.command(parsed.id, parsed.feature, n, received);
  }

  // --- Protective actions ------------------------------------------------------------

  /**
   * A Turn off kept in /data (sent again by the reads until the channel reads
   * off, while SUPLA has not answered it 2xx). Returns the kept entry.
   */
  keepStop(id) {
    this.stopArrived.set(id, this.mono());
    const stop = { at: this.now(), resends: 0 };
    this.memory.pendingStops[id] = stop;
    const entries = Object.entries(this.memory.pendingStops);
    if (entries.length > LIMITS.guards) {
      entries.sort((a, b) => a[1].at - b[1].at);
      for (const [old] of entries.slice(0, entries.length - LIMITS.guards)) {
        delete this.memory.pendingStops[old];
      }
    }
    this.saveSoon().catch(() => {});
    return stop;
  }

  /**
   * SUPLA answered 2xx to that kept Turn off (marked on its own entry: a newer
   * Turn off of the channel has its own, never marked by this one): it is never
   * sent again by itself (decision of Louis, 2026-12-02). A later read showing
   * the channel on is a turning on by someone else, accepted.
   */
  ackStop(id, stop) {
    if (!stop || stop.acked) return;
    stop.acked = true;
    this.stopAcked.set(id, this.mono());
    this.saveSoon().catch(() => {});
  }

  /** When the kept Turn off of a channel last arrived or left (mono): a read must leave after it. */
  stopMark(id) {
    return Math.max(this.stopArrived.get(id) ?? -Infinity, this.stopSent.get(id) ?? -Infinity);
  }

  /**
   * Any read of a channel (list, command, follow-up, Test) that left after its
   * kept Turn off and shows it off: done. Once seen off, a later "on" is a new
   * movement (the SUPLA app, a switch), never targeted by a resend.
   */
  seenOff(channel, leftAt) {
    const id = channel?.id;
    if (!this.memory.pendingStops[id] || leftAt <= this.stopMark(id)) return;
    if (channel.connected === true && channel.state?.on === false) this.dropStop(id);
  }

  dropStop(id) {
    if (!this.memory.pendingStops[id]) return;
    delete this.memory.pendingStops[id];
    this.saveSoon().catch(() => {});
  }

  /** After a Close: the Open of that gate is refused 30 s (in /data, never waited for). */
  setCloseGuard(id) {
    this.guards.set(id, this.mono() + TIMINGS.closeGuard);
    this.memory.closeGuards[id] = { until: this.now() + TIMINGS.closeGuard };
    const entries = Object.entries(this.memory.closeGuards);
    if (entries.length > LIMITS.guards) {
      entries.sort((a, b) => a[1].until - b[1].until);
      for (const [old] of entries.slice(0, entries.length - LIMITS.guards)) {
        delete this.memory.closeGuards[old];
      }
    }
    this.saveSoon().catch(() => {});
  }

  /**
   * Sends a protective action: no option (but the garage door's), no pause, no
   * quota, no read, no lock of the channel; tried again (4 attempts at most,
   * 250 ms apart) within the budget while it did not reach SUPLA. A Turn off
   * or a Stop is also tried again when it may have left without an answer
   * (both are harmless twice); a Close never is (one more impulse could open
   * the gate again).
   * Its own client and signal (the configuration of the click), never cut by
   * a new session (Test button, another token): only by the container stopping.
   * `recheck()` runs right before each first byte (it may throw a Refusal).
   * @returns {Promise<{ ok: boolean, err?: Error, left: boolean, answered: boolean }>}
   */
  async sendProtective(id, action, deadline, { attempts = 4, recheck, config = this.config } = {}) {
    let lastErr;
    let everLeft = false;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (this.closed) break;
      let left = false;
      const client = this.newClient(this.protectAbort.signal, config);
      try {
        await client.execute(
          id,
          action,
          {},
          {
            timeout: Math.max(300, deadline - this.mono()),
            beforeSend: () => {
              recheck?.();
              left = true;
              if (action === 'TURN_OFF') this.stopSent.set(id, this.mono());
            },
          },
        );
        return { ok: true, left: true, answered: true };
      } catch (err) {
        if (err instanceof Refusal) throw err;
        lastErr = err;
        everLeft ||= left;
        if (err?.answered && !pausing(err)) return { ok: false, err, left, answered: true };
        this.sideError(err);
        const maybe = left && err?.sent;
        if (maybe && action === 'CLOSE') break;
        if (this.mono() + TIMINGS.protectRetry > deadline) break;
        await this.sleep(TIMINGS.protectRetry);
      } finally {
        client.close();
      }
    }
    return { ok: false, err: lastErr, left: everLeft, answered: false };
  }

  /** A protective action: Turn off, Stop or Close (Close of a garage door needs the gate option). */
  async protect(id, key, action, received) {
    const deadline = received + TIMINGS.commandBudget;
    const c = this.config;
    if (c.error || !c.token) throw this.refusal('notConfigured');
    if (key === F.GARAGE_CLOSE && c.allowOpenGates !== true) throw this.refusal('gatesOff');
    // The gate option of a garage door's Close, read again before each attempt.
    const recheck =
      key === F.GARAGE_CLOSE
        ? () => {
            if (this.config.allowOpenGates !== true) throw this.refusal('gatesOff');
          }
        : undefined;
    const state = this.channelCommand(id);
    // Newer than anything waiting for this channel: a command not sent yet is cancelled.
    state.epoch += 1;
    state.stopping += 1;
    try {
      if (action === 'CLOSE') this.setCloseGuard(id);
      const stop = action === 'TURN_OFF' ? this.keepStop(id) : undefined;
      const r = await this.sendProtective(id, action, deadline, { recheck, config: c });
      if (r.ok) {
        this.ackStop(id, stop);
        this.unconfirmed.add(id);
        this.noteResult(T.result.sent(action));
        this.followUp(id, action, PROTECT_WANTED[action]);
        return undefined;
      }
      if (r.answered) {
        // SUPLA Cloud answered with an error (400: not possible on this channel, 403: scope).
        if (action === 'TURN_OFF') this.dropStop(id);
        this.noteResult(T.result.refused(action, r.err));
        throw this.refusal('refusedBySupla', r.err);
      }
      if (action === 'TURN_OFF') {
        // Kept: the reads send it again until the channel reads off.
        // A Turn off that may have left without an answer is "sent, without
        // confirmation", one that never left "not taken": kept either way.
        this.noteResult(r.left ? T.result.keptUnconfirmed : T.result.kept);
        if (r.left) this.followUp(id, action, PROTECT_WANTED[action]);
        throw this.refusal(r.left ? 'keptUnconfirmed' : 'kept');
      }
      if (r.left) {
        this.unconfirmed.add(id);
        this.noteResult(T.result.unconfirmed(action));
        this.followUp(id, action, PROTECT_WANTED[action]);
        throw this.refusal('unconfirmed');
      }
      this.noteResult(T.result.nothingSent(action, r.err));
      throw this.refusal('nothingSent', r.err);
    } finally {
      state.stopping -= 1;
    }
  }

  /**
   * The Turn offs kept, after a read of the list that left after their arrival
   * and their last send: read off, they are done (`seenOff`); read on, sent again (3 times at most)
   * unless SUPLA answered one 2xx (then turned on by someone else: accepted, dropped);
   * offline or unknown, they wait. Older than 10 min, they are dropped.
   */
  async resendStops(generation, leftAt) {
    const now = this.now();
    for (const [id, stop] of Object.entries(this.memory.pendingStops)) {
      if (!this.current(generation)) return;
      if (now - stop.at >= TIMINGS.pendingStopMax || stop.at > now) {
        this.dropStop(id);
        continue;
      }
      const c = this.channels.get(id);
      if (!c || c.connected !== true) continue;
      // Only a read that left after the Turn off arrived and after its last send.
      if (leftAt <= this.stopMark(id)) continue;
      if (c.state.on !== true) continue;
      if (stop.acked) {
        // Taken by SUPLA (2xx), read on by a read that left after that answer:
        // turned on again by someone else (app, switch). Accepted, never sent again.
        if (leftAt <= (this.stopAcked.get(id) ?? -Infinity)) continue;
        this.dropStop(id);
        this.noteResult(T.result.onAgain);
        this.logger.info(
          `SUPLA: channel ${id} reads on after its Turn off was taken: turned on again elsewhere, not sent again`,
        );
        continue;
      }
      if (stop.resends >= LIMITS.stopResends) {
        this.dropStop(id);
        this.noteResult(T.result.notApplied('TURN_OFF'));
        continue;
      }
      stop.resends += 1;
      this.saveSoon().catch(() => {});
      const state = this.channelCommand(id);
      state.epoch += 1;
      // One attempt per read (the next read tries again).
      const r = await this.sendProtective(id, 'TURN_OFF', this.mono() + TIMINGS.commandBudget, {
        attempts: 1,
      });
      if (r.ok) this.ackStop(id, stop);
      if (r.answered && !r.ok) this.dropStop(id);
      this.logger.info(
        `SUPLA: Turn off of channel ${id} sent again (${r.ok ? 'taken' : 'not taken'})`,
      );
    }
  }

  // --- Other commands ------------------------------------------------------------------

  /** Every check of a command (again right before its first byte), on the configuration of now. */
  check(id, plan, state, epoch) {
    const c = this.config;
    if (c.error) throw this.refusal('notConfigured');
    if (plan?.option && c[plan.option] !== true) throw this.refusal(OPTION_REFUSAL[plan.option]);
    if (this.blocked) throw this.refusal('tokenRefused');
    if (this.paused()) throw this.refusal('paused', Math.ceil(this.pauseLeft() / 1000));
    if (this.quotaSpent()) throw this.refusal('quota');
    if (state.epoch !== epoch || state.stopping > 0) throw this.refusal('stopArrived');
    if (plan?.action === 'OPEN' && this.guardLeft(id) > 0) {
      throw this.refusal('closeGuard', Math.ceil(this.guardLeft(id) / 1000));
    }
  }

  /** A channel read again (command, follow-up): its values replace the old ones. */
  updateChannel(channel, leftAt) {
    this.seenOff(channel, leftAt);
    const old = this.channels.get(channel.id);
    if (!old) return;
    this.channels.set(channel.id, { ...channel, name: old.name, readAt: this.mono(), leftAt });
  }

  /**
   * One command (not a protective one): decided on a read of the channel made
   * after the click; one at a time per channel; sent within 3.5 s of the click
   * or not at all; "done" only once a later read shows it.
   */
  async command(id, key, value, received) {
    const deadline = received + TIMINGS.commandBudget;
    const generation = this.generation;
    const state = this.channelCommand(id);
    const epoch = state.epoch;
    // A first check on the last read (the option of a relay, a gate...).
    const known = this.channels.get(id);
    const early = known ? planOf(known.kind, key, value) : undefined;
    if (early?.refuse === 'badValue' || early?.refuse === 'readOnly')
      throw this.refusal(early.refuse);
    this.check(id, early?.refuse ? undefined : early, state, epoch);
    if (state.busy) throw this.refusal('busy');
    state.busy = true;
    let left = false;
    let sentAt = Infinity;
    let plan;
    try {
      const client = this.sessionClient();
      let channel;
      const leftAt = this.mono();
      try {
        ({ channel } = await client.channel(id, {
          timeout: Math.max(200, deadline - TIMINGS.sendReserve - this.mono()),
        }));
      } catch (err) {
        this.sideError(err);
        if (err?.kind === 'notfound') throw this.refusal('gone');
        throw this.refusal('readFailed', err);
      }
      if (!this.current(generation)) throw this.refusal('configChanged');
      if (!channel) throw this.refusal('functionChanged');
      this.updateChannel(channel, leftAt);
      plan = planOf(channel.kind, key, value);
      if (plan.refuse) throw this.refusal(plan.refuse);
      if (channel.connected !== true) throw this.refusal('offline');
      // Nothing changed during the read (option, newer stop, pause, quota, guard).
      this.check(id, plan, state, epoch);
      if (plan.wanted?.(channel.state)) {
        // Already so: nothing sent.
        this.noteResult(T.result.confirmed(plan.action));
        return undefined;
      }
      if (this.mono() > deadline - 300) throw this.refusal('tooLate');
      const beforeSend = () => {
        if (!this.current(generation)) throw this.refusal('configChanged');
        this.check(id, plan, state, epoch);
        if (this.mono() > deadline - 100) throw this.refusal('tooLate');
        left = true;
        sentAt = this.mono();
      };
      try {
        await client.execute(id, plan.action, plan.params, {
          timeout: Math.max(100, deadline - this.mono()),
          beforeSend,
        });
      } catch (err) {
        if (err instanceof Refusal) throw err;
        this.sideError(err);
        // No answer, or a 5xx after the request left: SUPLA may have taken it.
        const maybe = left && err?.sent && (!err.answered || err.kind === 'server');
        if (maybe) {
          this.noteResult(T.result.unconfirmed(plan.action));
          if (this.current(generation)) {
            this.unconfirmed.add(id);
            this.followUp(id, plan.action, plan.wanted);
          }
          throw this.refusal('unconfirmed');
        }
        if (left && err?.answered) {
          this.noteResult(T.result.refused(plan.action, err));
          throw this.refusal('refusedBySupla', err);
        }
        this.noteResult(T.result.nothingSent(plan.action, err));
        throw this.refusal('nothingSent', err);
      }
      // A newer command of this channel taken by SUPLA (2xx): a Turn off kept
      // that arrived and left before it is not sent again. A 4xx, a 429, a
      // redirection or no answer keep it (in doubt, the stop goes).
      if (this.stopMark(id) < sentAt) this.dropStop(id);
      this.unconfirmed.add(id);
      this.noteResult(T.result.sent(plan.action));
      this.followUp(id, plan.action, plan.wanted);
      return undefined;
    } finally {
      state.busy = false;
    }
  }

  /**
   * Reads after a command (they do not count as the reads of the interval):
   * done once the channel reads as asked; else "not applied yet" after the
   * last one. A command without a sensor to read is only "taken".
   */
  followUp(id, action, wanted) {
    const delays = TIMINGS.confirm;
    const generation = this.generation;
    const last = Math.max(...delays);
    const timers = [];
    const finish = (text) => {
      for (const t of timers) {
        this.timers.clearTimeout(t);
        this.followUps.delete(t);
      }
      this.unconfirmed.delete(id);
      if (text) this.noteResult(text);
    };
    for (const delay of delays) {
      const timer = this.later(delay, async () => {
        this.followUps.delete(timer);
        const final = delay === last;
        if (!this.current(generation) || this.readBlocker() || this.paused()) {
          if (final && this.current(generation)) finish(T.result.notApplied(action));
          return;
        }
        try {
          const leftAt = this.mono();
          const { channel } = await this.sessionClient().channel(id);
          if (!this.current(generation) || !channel) return;
          this.updateChannel(channel, leftAt);
          this.background(this.publishStates());
          const noSensor =
            (action === 'OPEN' || action === 'CLOSE') && channel.state.closed === undefined;
          if (wanted === undefined || noSensor) {
            if (final) finish(action === 'STOP' ? undefined : T.result.cannotConfirm(action));
            return;
          }
          if (channel.connected === true && wanted(channel.state)) {
            finish(T.result.confirmed(action));
            return;
          }
          if (final) finish(T.result.notApplied(action));
        } catch (err) {
          this.sideError(err);
          if (final && this.current(generation)) finish(T.result.notApplied(action));
        }
      });
      timers.push(timer);
      this.followUps.add(timer);
    }
  }

  // --- Configuration screen button ---------------------------------------------------

  async testConnection() {
    await this.loadMemory();
    const now = this.mono();
    if (this.lastTest && now - this.lastTest.at < TIMINGS.testSpacing) return this.lastTest.result;
    const result = await this.runTest();
    this.lastTest = { at: this.mono(), result };
    return result;
  }

  async runTest() {
    const c = this.config;
    if (c.error) return T.configError(c.error);
    const generation = this.generation;
    let client;
    try {
      if (this.paused()) {
        const { message } = this.statusText();
        return T.test.paused(message, Math.ceil(this.pauseLeft() / 1000));
      }
      if (this.quotaWaitLeft() > 0) {
        const { message } = this.statusText();
        return T.test.paused(message, Math.ceil(this.quotaWaitLeft() / 1000));
      }
      const wait = this.lastReadMono + this.readInterval() - this.mono();
      if (wait > 0 && !this.blocked) {
        const { message } = this.statusText();
        return T.test.waiting(message, Math.ceil(wait / 1000));
      }
      this.noteAttempt();
      const token = c.token;
      client = this.newClient(undefined, c);
      const leftAt = this.mono();
      let list;
      try {
        list = await client.channels();
      } catch (err) {
        if (err?.kind === 'unauth' && err.envelope && this.current(generation)) {
          this.refuseToken(token);
          return T.tokenRefused;
        }
        throw err;
      }
      const ok = T.test.ok(list.items.length);
      if (!this.current(generation)) return ok;
      this.takeChannels(list, leftAt);
      if (this.blocked) {
        this.clearRefusal();
        this.logger.info('SUPLA: token accepted again (Test button)');
        this.background(
          this.start(this.raw).then(() => (this.config.error ? undefined : this.takeRead())),
        );
      } else {
        this.background(this.takeRead());
      }
      return ok;
    } catch (err) {
      this.sideError(err);
      if (!(err instanceof SuplaError)) this.logger.error('SUPLA: test failed', err);
      if (err?.kind === 'forbidden') return T.forbidden;
      return T.failure(err);
    } finally {
      client?.close();
    }
  }
}

/** What confirms a protective action (undefined: nothing to read; a Stop leaves the shutter anywhere). */
const PROTECT_WANTED = {
  TURN_OFF: (s) => s.on === false,
  STOP: undefined,
  CLOSE: (s) => s.closed === true,
};
