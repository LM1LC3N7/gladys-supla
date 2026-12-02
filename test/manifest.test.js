// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here. The version is
// never pinned (the Release workflow bumps it): only its shape and agreement.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { DEFAULT_CONFIG } from '../src/config.js';
import { ACTIONS, FUNCTIONS, OPTIONS, POLL_INTERVAL } from '../src/constants.js';
import { KINDS, buildDevice } from '../src/devices.js';
import { planOf } from '../src/app.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const handlers = read('src/handlers.js');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, entry] of node.entries()) yield* texts(entry, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics; one version everywhere (semver, never pinned)', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.1.0');
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.name, 'gladys-supla');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-supla:${manifest.version}`);
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.countries, undefined, 'the whole world');
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    const docs = read(`docs/${lang}.md`);
    assert.ok(docs.length >= 300, `docs/${lang}.md is too short for the store`);
    assert.match(docs, /not\s+affiliated\s+with\s+SUPLA|sans\s+lien\s+avec\s+SUPLA/i);
    assert.match(
      docs,
      /never\s+tested\s+with\s+a\s+real\s+device|jamais\s+testé\s+avec\s+un\s+vrai\s+appareil/i,
    );
  }
  assert.match(manifest.config_schema[0].description.fr, /Jamais testé avec un vrai appareil/);
  assert.match(manifest.config_schema[0].description.en, /Never tested with a real device/);
});

test('every text is in English and French', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
});

test('the token: a secret field without default, described as the rules ask', () => {
  const secrets = manifest.config_schema.filter((f) => f.type === 'secret');
  assert.deepEqual(
    secrets.map((f) => f.key),
    ['token'],
  );
  for (const field of secrets) {
    assert.ok(!('default' in field), 'never a default on a secret');
    assert.match(field.description.fr, /Gardé par Gladys dans sa base, jamais réaffiché/);
    assert.match(field.description.en, /Kept by Gladys in its database, never shown again/);
    assert.doesNotMatch(JSON.stringify(field), /chiffr|encrypt|hach|hash/i);
  }
  // No password anywhere: a token only.
  assert.ok(!manifest.config_schema.some((f) => /password|username/i.test(f.key)));
  // Sent only to SUPLA Cloud, said so.
  assert.match(
    secrets[0].description.en,
    /sent only to SUPLA Cloud \(the server named inside the token, in HTTPS\)/,
  );
});

test('the configuration matches the code; the sensitive buttons are off by default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(DEFAULT_CONFIG)) {
    assert.ok(fields[key], `${key} is not in the config_schema`);
    assert.deepEqual(fields[key].default, value, key);
  }
  for (const field of manifest.config_schema.filter((f) => f.default !== undefined)) {
    assert.ok(field.key in DEFAULT_CONFIG, `${field.key} has no default in the code`);
  }
  for (const key of ['allow_relays', 'allow_open_gates', 'allow_open_doors']) {
    assert.equal(fields[key].type, 'boolean');
    assert.equal(fields[key].default, false, `${key} off by default`);
  }
  assert.deepEqual(Object.values(OPTIONS).sort(), [
    'allowOpenDoors',
    'allowOpenGates',
    'allowRelays',
  ]);
  // The sensitive ones need their option; the protective ones none (but Close a garage door).
  assert.equal(planOf('relay', 'power', 1).option, 'allowRelays');
  assert.equal(planOf('relay', 'power', 0).option, null);
  assert.equal(planOf('light', 'power', 1).option, null);
  assert.equal(planOf('gate', 'gate_open', 1).option, 'allowOpenGates');
  assert.equal(planOf('gate', 'gate_close', 1).option, null);
  assert.equal(planOf('garage', 'garage_open', 1).option, 'allowOpenGates');
  assert.equal(planOf('garage', 'garage_close', 1).option, 'allowOpenGates');
  assert.equal(planOf('lock', 'unlock', 1).option, 'allowOpenDoors');
  assert.equal(planOf('shutter', 'shutter_state', 0).option, null);
  assert.equal(fields.token.required, true);
  assert.deepEqual(
    [fields.poll_interval.min, fields.poll_interval.max, fields.poll_interval.default],
    [POLL_INTERVAL.min, POLL_INTERVAL.max, POLL_INTERVAL.default],
  );
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    for (const lang of ['en', 'fr']) {
      assert.ok(section.description[lang].length <= 1000, `${section.key}.${lang}`);
    }
    assert.ok((section.links ?? []).every((l) => l.url.startsWith('https://')));
  }
  assert.ok(!manifest.config_schema.some((f) => f.key.startsWith('gladys_')), 'no gladys_ key');
});

test('the actions are the ones the code handles', () => {
  assert.deepEqual(manifest.actions.map((a) => a.key).sort(), Object.values(ACTIONS).sort());
  for (const name of Object.keys(ACTIONS)) {
    assert.ok(handlers.includes(`onAction(ACTIONS.${name}`), `ACTIONS.${name} has no handler`);
  }
});

test('categories; no countries (world-wide); nothing more than the devices', () => {
  const text = JSON.stringify(manifest);
  assert.doesNotMatch(text, /user[-_ ]?agent/i);
  assert.deepEqual(manifest.categories, ['lighting', 'security']);
  assert.equal(manifest.keywords, undefined);
  for (const key of [
    'network_discovery',
    'network_wake',
    'containers',
    'scene_actions',
    'widgets',
  ]) {
    assert.equal(manifest[key], undefined, key);
  }
});

// --- Option rules of the core -------------------------------------------------------

const CORE_NORMALIZE = '/home/claude/code/Gladys/server/utils/normalizeSupportedOptions.js';
const normalizeSupportedOptions = existsSync(CORE_NORMALIZE)
  ? createRequire(import.meta.url)(CORE_NORMALIZE).normalizeSupportedOptions
  : undefined;
const OPTION_KEYS = ['id', 'value', 'label', 'sort_order'];
function checkOptions(options, where, allowStringValues) {
  assert.ok(Array.isArray(options) && options.length > 0, `${where}: options`);
  for (const [i, option] of options.entries()) {
    const at = `${where}[${i}]`;
    assert.equal(typeof option.label, 'string', `${at}.label must be a string`);
    assert.ok(option.label.trim().length > 0, `${at}.label is blank`);
    assert.equal(option.label, option.label.trim(), `${at}.label has surrounding whitespace`);
    assert.ok(
      Number.isInteger(option.value) ||
        (allowStringValues &&
          typeof option.value === 'string' &&
          option.value.length > 0 &&
          option.value === option.value.trim()),
      `${at}.value`,
    );
    assert.deepEqual(
      Object.keys(option).filter((k) => !OPTION_KEYS.includes(k)),
      [],
      `${at}: unknown key`,
    );
  }
  const values = options.map((o) => `${o.value}`);
  assert.equal(new Set(values).size, values.length, `${where}: duplicate values`);
  if (normalizeSupportedOptions) {
    assert.doesNotThrow(() => normalizeSupportedOptions(options, { allowStringValues }), where);
  }
}

test('the option rules reject what the core rejects (the guard itself)', () => {
  assert.throws(() => checkOptions([{ value: 0, label: { en: 'x' } }], 'bad', false), /string/);
  assert.throws(() => checkOptions([{ value: 0, label: ' ' }], 'bad', false), /blank/);
  assert.throws(() => checkOptions([{ value: 0, label: 'a ' }], 'bad', false), /whitespace/);
});

const channels = () =>
  Object.entries(KINDS).map(([kind], i) => ({
    id: String(i + 1),
    name: `Channel ${i + 1}`,
    fn: Object.keys(FUNCTIONS).find((f) => FUNCTIONS[f] === kind),
    kind,
  }));

test('the devices: gates, garage doors and locks are buttons, never a switch; supported_options follow the core', () => {
  const gladys = createFakeGladys();
  for (const language of ['en', 'fr']) {
    for (const c of channels()) {
      const device = buildDevice(gladys, c, { language });
      assert.equal(device.features.length, KINDS[c.kind].length);
      for (const feature of device.features) {
        for (const k of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
          assert.ok(feature[k] !== undefined && feature[k] !== null, `${feature.external_id} ${k}`);
        }
        if (feature.supported_options !== undefined) {
          checkOptions(feature.supported_options, feature.external_id, feature.type === 'select');
        }
        assert.ok(feature.name.trim().length > 0 && feature.name === feature.name.trim());
        if (['gate', 'garage', 'lock'].includes(c.kind) && !feature.read_only) {
          assert.deepEqual([feature.category, feature.type], ['button', 'push']);
        }
        if (feature.category === 'switch')
          assert.equal(c.kind, 'relay', 'a switch is a relay only');
      }
    }
  }
  for (const field of manifest.config_schema.filter((f) => f.type === 'select')) {
    for (const lang of ['en', 'fr']) {
      checkOptions(
        field.options.map((o) => ({ value: o.value, label: o.label[lang] })),
        `${field.key}.${lang}`,
        true,
      );
    }
  }
});

test('the Discovery is accepted by the fake Gladys (categories, types, units)', async () => {
  const gladys = createFakeGladys();
  await gladys.connect();
  const devices = channels().map((c) => buildDevice(gladys, c));
  await gladys.publishDiscoveredDevices(devices);
  assert.equal(gladys.fake.discoveredDevices.length, Object.keys(KINDS).length);
  await gladys.disconnect();
});

const CORE_CONSTANTS = '/home/claude/code/Gladys/server/utils/constants.js';

test('units: only those the core lists for the category', () => {
  const gladys = createFakeGladys();
  const core = existsSync(CORE_CONSTANTS)
    ? createRequire(import.meta.url)(CORE_CONSTANTS)
    : undefined;
  let seen = 0;
  for (const c of channels()) {
    for (const feature of buildDevice(gladys, c).features) {
      if (feature.unit === undefined) continue;
      seen += 1;
      if (core) {
        assert.ok(
          core.DEVICE_FEATURE_UNITS_BY_CATEGORY[feature.category].includes(feature.unit),
          feature.external_id,
        );
      }
    }
  }
  assert.ok(seen >= 3);
});
