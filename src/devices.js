// -----------------------------------------------------------------------------
// The Gladys devices of a SUPLA account (pure): one device per channel with a
// function handled, `ext:<selector>:supla-channel:<channel id>`, the id given
// by SUPLA Cloud (fixed rule, documented). Its features depend on the kind of
// the channel (src/constants.js, FUNCTIONS):
//
//   thermometer, humidity, humidityTemperature, pressure   readings
//   opening            closed (opening sensor: 1 closed, 0 open)
//   light              power (light)
//   dimmer             power, brightness
//   rgb, dimmerRgb     power, brightness, color
//   relay              power (switch): Turn on behind an option, Turn off never blocked
//   shutter            shutter_state (open / close / stop), position (% open)
//   gate               closed, gate_open (behind an option), gate_close (never blocked)
//   garage             closed, garage_open, garage_close (both behind the option:
//                      an up-and-over door moves on one impulse)
//   lock               unlock (behind an option)
//
// The gate, garage and lock actions are `button`/`push` features, never a
// switch nor a binary: a "turn everything off" of a voice assistant, MCP or a
// `switch` scene action must not reach them.
//
// A device published again never loses a feature: the features of the device
// created in Gladys (`gladys.devices`) are added back when the blueprint
// lacks them.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import { CHANNEL_ID } from './api.js';
import { DEVICE_TYPE, FEATURES as F } from './constants.js';
import { featureName, kindName } from './i18n.js';

const reading = (extra) => ({ read_only: true, has_feedback: false, keep_history: true, ...extra });
const temperature = () =>
  reading({
    category: C.TEMPERATURE_SENSOR,
    type: T.SENSOR.DECIMAL,
    unit: U.CELSIUS,
    min: -100,
    max: 150,
  });
const humidity = () =>
  reading({
    category: C.HUMIDITY_SENSOR,
    type: T.SENSOR.DECIMAL,
    unit: U.PERCENT,
    min: 0,
    max: 100,
  });
const pressure = () =>
  reading({
    category: C.PRESSURE_SENSOR,
    type: T.SENSOR.DECIMAL,
    unit: U.HECTO_PASCAL,
    min: 0,
    max: 2000,
  });
const closed = () => reading({ category: C.OPENING_SENSOR, type: T.SENSOR.BINARY, min: 0, max: 1 });
const control = (category, type, min, max, feedback = true) => ({
  category,
  type,
  min,
  max,
  read_only: false,
  has_feedback: feedback,
  keep_history: true,
});
const lightPower = () => control(C.LIGHT, T.LIGHT.BINARY, 0, 1);
const relayPower = () => control(C.SWITCH, T.SWITCH.BINARY, 0, 1);
const brightness = () => control(C.LIGHT, T.LIGHT.BRIGHTNESS, 0, 100);
const color = () => control(C.LIGHT, T.LIGHT.COLOR, 0, 0xffffff);
const shutterState = () => ({
  ...control(C.SHUTTER, T.SHUTTER.STATE, -1, 1, false),
  keep_history: false,
});
const position = () => control(C.SHUTTER, T.SHUTTER.POSITION, 0, 100);
const button = () => ({
  category: C.BUTTON,
  type: T.BUTTON.PUSH,
  min: 0,
  max: 1,
  read_only: false,
  has_feedback: false,
  keep_history: false,
});

/** kind -> [feature key, definition] (in the external ids: forever). */
export const KINDS = {
  thermometer: [[F.TEMPERATURE, temperature()]],
  humidity: [[F.HUMIDITY, humidity()]],
  humidityTemperature: [
    [F.TEMPERATURE, temperature()],
    [F.HUMIDITY, humidity()],
  ],
  pressure: [[F.PRESSURE, pressure()]],
  opening: [[F.CLOSED, closed()]],
  light: [[F.POWER, lightPower()]],
  dimmer: [
    [F.POWER, lightPower()],
    [F.BRIGHTNESS, brightness()],
  ],
  rgb: [
    [F.POWER, lightPower()],
    [F.BRIGHTNESS, brightness()],
    [F.COLOR, color()],
  ],
  dimmerRgb: [
    [F.POWER, lightPower()],
    [F.BRIGHTNESS, brightness()],
    [F.COLOR, color()],
  ],
  relay: [[F.POWER, relayPower()]],
  shutter: [
    [F.SHUTTER_STATE, shutterState()],
    [F.POSITION, position()],
  ],
  gate: [
    [F.CLOSED, closed()],
    [F.GATE_OPEN, button()],
    [F.GATE_CLOSE, button()],
  ],
  garage: [
    [F.CLOSED, closed()],
    [F.GARAGE_OPEN, button()],
    [F.GARAGE_CLOSE, button()],
  ],
  lock: [[F.UNLOCK, button()]],
};

const ALL_KEYS = new Set(Object.values(F));

/** The features a kind has (the keys). */
export const keysOf = (kind) => new Set((KINDS[kind] ?? []).map(([key]) => key));

export const idsOf = (gladys, id) => gladys.externalIds(DEVICE_TYPE, id);

/** The features of the created device the blueprint lacks, appended (never fewer). */
export function withCreatedFeatures(device, devices) {
  const created = (devices ?? []).find((d) => d?.external_id === device.external_id);
  if (!created) return device;
  const known = new Set(device.features.map((f) => f.external_id));
  const extra = (created.features ?? []).filter(
    (f) => f && typeof f.external_id === 'string' && !known.has(f.external_id),
  );
  if (extra.length === 0) return device;
  return { ...device, features: [...device.features, ...extra] };
}

/** The device of a channel read from SUPLA: { id, name, kind, fn }. */
export function buildDevice(gladys, channel, { language = 'fr' } = {}) {
  const ids = idsOf(gladys, channel.id);
  const name = channel.name ?? `${kindName(channel.kind, language)} ${channel.id}`;
  return withCreatedFeatures(
    {
      name: name.slice(0, 80),
      external_id: ids.device,
      model: `SUPLA ${channel.fn}`.slice(0, 80),
      should_poll: false,
      features: KINDS[channel.kind].map(([key, definition]) => ({
        name: featureName(key, language, channel.kind),
        external_id: ids.feature(key),
        ...definition,
      })),
    },
    gladys.devices,
  );
}

/**
 * What a device or feature external id of this integration designates:
 * { id, feature } (feature null for a device), or null.
 */
export function parseExternalId(gladys, externalId) {
  if (typeof externalId !== 'string' || externalId.length > 300) return null;
  const prefix = gladys.externalId(`${DEVICE_TYPE}:`);
  if (!externalId.startsWith(prefix)) return null;
  const [id, feature, ...rest] = externalId.slice(prefix.length).split(':');
  if (rest.length > 0 || !CHANNEL_ID.test(id ?? '')) return null;
  if (feature === undefined) return { id, feature: null };
  if (!ALL_KEYS.has(feature)) return null;
  return { id, feature };
}
