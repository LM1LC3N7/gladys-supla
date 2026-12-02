import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, normalizeConfig, serverOf } from '../src/config.js';
import { TOKEN } from './helpers/fakeSupla.js';

const b64 = (t) => Buffer.from(t).toString('base64');
const tok = (url, secret = 'NzQ5ZWQ0YjQ1ZTkzN2E0ZGM2ZDlh') => `${secret}.${b64(url)}`;

test('the token names its server: HTTPS, host and port read from it', () => {
  const c = normalizeConfig({ token: ` ${TOKEN} ` });
  assert.equal(c.error, undefined);
  assert.equal(c.token, TOKEN);
  assert.deepEqual(c.server, {
    url: 'https://svr1.supla.test',
    hostname: 'svr1.supla.test',
    port: 443,
  });
  assert.deepEqual(serverOf(tok('https://cloud.example.org:8443')), {
    url: 'https://cloud.example.org:8443',
    hostname: 'cloud.example.org',
    port: 8443,
  });
  // base64url (no padding, - and _) is read the same.
  const url = tok('https://svr12.supla.org/').replace(/=+$/, '').replace(/\+/g, '-');
  assert.equal(normalizeConfig({ token: url }).server.hostname, 'svr12.supla.org');
});

test('a token without a readable HTTPS server is refused, never sent', () => {
  for (const [token, error] of [
    ['', 'no-token'],
    [`Bearer ${TOKEN}`, 'bearer'],
    ['abc', 'bad-token'],
    [TOKEN.split('.')[0], 'bad-token'],
    [`${TOKEN}\r\nX: y`, 'bad-token'],
    [tok('http://svr1.supla.org'), 'not-https'],
    [tok('https://user:pw@svr1.supla.org'), 'bad-server'],
    [tok('https://svr1.supla.org/api?x=1'), 'bad-server'],
    [tok('https://svr1.supla.org/other'), 'bad-server'],
    [tok('not a url at all'), 'bad-server'],
    [tok('https://evil_host.org'), 'bad-server'],
    // IP addresses and local names: no public authority signs them.
    [tok('https://127.0.0.1'), 'bad-server'],
    [tok('https://10.0.0.5:8443'), 'bad-server'],
    [tok('https://169.254.169.254'), 'bad-server'],
    [tok('https://0'), 'bad-server'],
    [tok('https://2130706433'), 'bad-server'],
    [tok('https://[::1]'), 'bad-server'],
    [tok('https://localhost'), 'bad-server'],
    [tok('https://supla.localhost'), 'bad-server'],
    [tok('https://supla'), 'bad-server'],
  ]) {
    const c = normalizeConfig({ token });
    assert.equal(c.error, error, token);
    assert.equal(c.token, '');
    assert.equal(c.server, null);
  }
});

test('the options: off unless exactly true; interval bounded; language', () => {
  const d = normalizeConfig({ token: TOKEN });
  assert.deepEqual(
    [d.allowRelays, d.allowOpenGates, d.allowOpenDoors, d.pollInterval, d.language],
    [false, false, false, 60, 'fr'],
  );
  for (const v of [1, 'yes', 'on', {}, 'TRUE']) {
    const c = normalizeConfig({
      token: TOKEN,
      allow_relays: v,
      allow_open_gates: v,
      allow_open_doors: v,
    });
    assert.deepEqual(
      [c.allowRelays, c.allowOpenGates, c.allowOpenDoors],
      [false, false, false],
      String(v),
    );
  }
  const on = normalizeConfig({
    token: TOKEN,
    allow_relays: 'true',
    allow_open_gates: true,
    allow_open_doors: true,
    poll_interval: 5,
    language: 'en',
  });
  assert.deepEqual(
    [on.allowRelays, on.allowOpenGates, on.allowOpenDoors, on.pollInterval, on.language],
    [true, true, true, 30, 'en'],
  );
  assert.equal(normalizeConfig({ token: TOKEN, poll_interval: 99_999 }).pollInterval, 3600);
  assert.equal(normalizeConfig({ token: TOKEN, poll_interval: '' }).pollInterval, 60);
  assert.equal(DEFAULT_CONFIG.allow_relays, false);
});
