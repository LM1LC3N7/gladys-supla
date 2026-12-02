// -----------------------------------------------------------------------------
// Fixed values of the integration: routes, device types, feature keys, the
// SUPLA functions handled, the actions that may be sent, timings and bounds.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration (its User-Agent). */
export const VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return /^\d+\.\d+\.\d+$/.test(pkg.version) ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export const USER_AGENT = `gladys-supla/${VERSION} (+https://github.com/LM1LC3N7/gladys-supla)`;

/**
 * The routes of SUPLA Cloud API v3 (`/api-docs` of every SUPLA Cloud). Only
 * these are called: the channel list and one channel (GET), and the execution
 * of an action on one channel (PATCH). No other change of the account.
 */
const INCLUDE = 'include=state,connected';
export const PATHS = {
  channels: `/api/v3/channels?hasFunction=true&${INCLUDE}`,
  channel: (id) => `/api/v3/channels/${id}?${INCLUDE}`,
  /** PATCH { action, ...params }: answered 202 once committed. */
  execute: (id) => `/api/v3/channels/${id}`,
};

/** The device type in the external ids: `ext:<selector>:supla-channel:<channel id>` (forever). */
export const DEVICE_TYPE = 'supla-channel';

/** Refresh interval (seconds). */
export const POLL_INTERVAL = { min: 30, max: 3600, default: 60 };

export const LANGUAGES = ['fr', 'en'];

/** The only value a `button`/`push` feature sends (BUTTON_PUSH.PRESSED of the core). */
export const PRESSED = 1;

/** The feature keys (in the external ids: forever). */
export const FEATURES = {
  TEMPERATURE: 'temperature',
  HUMIDITY: 'humidity',
  PRESSURE: 'pressure',
  CLOSED: 'closed',
  POWER: 'power',
  BRIGHTNESS: 'brightness',
  COLOR: 'color',
  SHUTTER_STATE: 'shutter_state',
  POSITION: 'position',
  GATE_OPEN: 'gate_open',
  GATE_CLOSE: 'gate_close',
  GARAGE_OPEN: 'garage_open',
  GARAGE_CLOSE: 'garage_close',
  UNLOCK: 'unlock',
};

/**
 * The SUPLA functions handled (`function.name` of a channel) and the kind of
 * Gladys device each one makes. Every other function (thermostats, meters,
 * valves, facade blinds...) is left out of v1.
 */
export const FUNCTIONS = {
  THERMOMETER: 'thermometer',
  HUMIDITY: 'humidity',
  HUMIDITYANDTEMPERATURE: 'humidityTemperature',
  PRESSURESENSOR: 'pressure',
  OPENINGSENSOR_GATEWAY: 'opening',
  OPENINGSENSOR_GATE: 'opening',
  OPENINGSENSOR_GARAGEDOOR: 'opening',
  OPENINGSENSOR_DOOR: 'opening',
  OPENINGSENSOR_ROLLERSHUTTER: 'opening',
  OPENINGSENSOR_ROOFWINDOW: 'opening',
  OPENINGSENSOR_WINDOW: 'opening',
  LIGHTSWITCH: 'light',
  DIMMER: 'dimmer',
  RGBLIGHTING: 'rgb',
  DIMMERANDRGBLIGHTING: 'dimmerRgb',
  POWERSWITCH: 'relay',
  STAIRCASETIMER: 'relay',
  CONTROLLINGTHEROLLERSHUTTER: 'shutter',
  CONTROLLINGTHEGATE: 'gate',
  CONTROLLINGTHEGARAGEDOOR: 'garage',
  CONTROLLINGTHEGATEWAYLOCK: 'lock',
  CONTROLLINGTHEDOORLOCK: 'lock',
};

/** The only actions this client can send (never TOGGLE, OPEN_CLOSE, COPY nor anything else). */
export const SUPLA_ACTIONS = [
  'TURN_ON',
  'TURN_OFF',
  'SET_RGBW_PARAMETERS',
  'REVEAL',
  'SHUT',
  'SHUT_PARTIALLY',
  'STOP',
  'OPEN',
  'CLOSE',
];

/** The options of the configuration that allow a sensitive action (all off by default). */
export const OPTIONS = {
  relays: 'allowRelays',
  gates: 'allowOpenGates',
  doors: 'allowOpenDoors',
};

export const ACTIONS = {
  TEST: 'test_connection',
};

export const TIMINGS = {
  /** A whole request (connection, TLS, answer). */
  readTimeout: 15_000,
  /** No byte for this long during an answer: the read is cut (a frozen read). */
  idleTimeout: 5000,
  /** A command is answered to Gladys within this (Gladys gives up at 5 s). */
  commandBudget: 3500,
  /** Time kept for the send itself after the read of a command. */
  sendReserve: 1200,
  /** A protective action failing before it reached SUPLA is tried again this often, within its budget. */
  protectRetry: 250,
  /** After a Close of a gate or a garage door: its Open is refused this long (the course). */
  closeGuard: 30_000,
  /** A Turn off kept in /data: read again and sent again until seen off, this long at most. */
  pendingStopMax: 10 * 60_000,
  /** Reads that confirm a command, after its answer. */
  confirm: [3000, 10_000, 30_000],
  /** 429 / 5xx: pause bounds. */
  rateLimitMin: 60_000,
  rateLimitMax: 6 * 3_600_000,
  /** Quota nearly used: reads wait until SUPLA frees some, within these bounds. */
  quotaWaitMin: 60_000,
  quotaWaitMax: 3_600_000,
  /** Other failures: back-off bounds. */
  retryMin: 60_000,
  retryMax: 30 * 60_000,
  /** A 403 on the channel list (scope missing): spaced, doubling up to this. */
  forbiddenMax: 3_600_000,
  /** /data: one read at a time, each bounded; unreadable: read again every 10 s. */
  dataWait: 2000,
  dataRetry: 10_000,
  /** The time of the last read written to /data at most this often. */
  attemptWriteEvery: 60_000,
  /** getConfig() failing: tried again after these delays, then every minute. */
  configRetry: [5000, 15_000, 30_000, 60_000],
  /** Test button: its last result given again within this delay. */
  testSpacing: 10_000,
  /** An unchanged state sent again this often (it stays recently dated in Gladys). */
  stateHeartbeat: 30 * 60_000,
  /** A command result stays in the status this long. */
  noteKeep: 10 * 60_000,
};

export const LIMITS = {
  /** The channel list (JSON): a larger one is cut before it is read whole. */
  listBytes: 4 * 1024 * 1024,
  /** A single channel. */
  objectBytes: 256 * 1024,
  /** Channels kept from a list (the others are left out, said in the status). */
  channels: 500,
  /** States sent to Gladys per minute (the host API takes 300). */
  statesPerMinute: 240,
  /** Names shown. */
  nameLength: 64,
  /** Close guards and kept Turn offs in /data. */
  guards: 200,
  /** A kept Turn off is sent again by the reads this many times at most. */
  stopResends: 3,
  /** Quota left under which the periodic reads wait (the commands keep a margin). */
  quotaFloor: 10,
  /** Quota left under which a command (not a protective one) is refused before sending. */
  quotaCommandFloor: 3,
};
