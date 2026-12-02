// Mutation checks of the guards: each mutant breaks one guard in a copy of the
// repository and must make a test fail (never hang: the whole process group is
// killed at the deadline). One at a time. Usage, from the repository:
//   memcap node scripts/mutants.mjs "$(mktemp -d)" [name filter]
// The directory given is the agent's own; it is emptied of each copy after use.
// node_modules is copied (never linked) into each copy.

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const REPO = resolve(new URL('..', import.meta.url).pathname);
const C = 'test/commands.test.js';
const A = 'test/app.test.js';
const X = 'test/api.test.js';
const G = 'test/config.test.js';
const R = 'test/realclock.test.js';
const ALL = [C, A, X, G, R, 'test/manifest.test.js', 'test/encoding.test.js'];
const APP = 'src/app.js';
const API = 'src/api.js';
const CFG = 'src/config.js';

/** [name, file, from (found exactly once), to, test files]. */
export const MUTANTS = [
  [
    'option of a command',
    APP,
    'if (plan?.option && c[plan.option] !== true) throw',
    'if (false) throw',
    [C],
  ],
  [
    'relay Turn on needs its option',
    APP,
    "option: kind === 'relay' ? 'allowRelays' : null,",
    'option: null,',
    [C],
  ],
  [
    'garage door Close needs the gate option',
    APP,
    'if (key === F.GARAGE_CLOSE && c.allowOpenGates !== true) throw',
    'if (false) throw',
    [C],
  ],
  [
    'newer stop of the channel',
    APP,
    'if (state.epoch !== epoch || state.stopping > 0) throw',
    'if (false) throw',
    [C],
  ],
  [
    'a protective action bumps the epoch',
    APP,
    '    state.epoch += 1;\n    state.stopping += 1;',
    '    state.stopping += 1;',
    [C],
  ],
  [
    'close guard',
    APP,
    "if (plan?.action === 'OPEN' && this.guardLeft(id) > 0) {",
    'if (false) {',
    [C],
  ],
  [
    'close guard read from /data',
    APP,
    'this.guards.set(id, Math.max(this.guards.get(id) ?? -Infinity, end));',
    '',
    [C],
  ],
  [
    'pause holds a command',
    APP,
    "if (this.paused()) throw this.refusal('paused'",
    "if (false) throw this.refusal('paused'",
    [C],
  ],
  [
    'Turn off is protective',
    APP,
    "if (key === F.POWER && value === 0) return 'TURN_OFF';",
    "if (false) return 'TURN_OFF';",
    [C],
  ],
  [
    'Close never sent twice',
    APP,
    "if (maybe && action === 'CLOSE') break;",
    'if (false) break;',
    [C],
  ],
  ['protective tried again', APP, 'attempt < attempts;', 'attempt < 1;', [C]],
  [
    'Turn off kept',
    APP,
    "const stop = action === 'TURN_OFF' ? this.keepStop(id) : undefined;",
    'const stop = undefined;',
    [C],
  ],
  [
    'Turn off sent again 3 times at most',
    APP,
    'if (stop.resends >= LIMITS.stopResends) {',
    'if (false) {',
    [C],
  ],
  [
    'a newer command taken (2xx) cancels the Turn off kept',
    APP,
    'if (this.stopMark(id) < sentAt) this.dropStop(id);',
    '',
    [C],
  ],
  [
    'only a 2xx of a newer command cancels the Turn off kept (not 429, 4xx, 3xx)',
    APP,
    '        left = true;\n        sentAt = this.mono();',
    '        left = true;\n        sentAt = this.mono();\n        this.dropStop(id);',
    [C],
  ],
  [
    'a Turn off arriving after the command left is kept',
    APP,
    'if (this.stopMark(id) < sentAt) this.dropStop(id);',
    'this.dropStop(id);',
    [C],
  ],
  [
    'the arrival of a Turn off counts, not only its send',
    APP,
    'return Math.max(this.stopArrived.get(id) ?? -Infinity, this.stopSent.get(id) ?? -Infinity);',
    'return this.stopSent.get(id) ?? -Infinity;',
    [C],
  ],
  [
    'a read decides on a Turn off only when it left after it',
    APP,
    'if (!this.memory.pendingStops[id] || leftAt <= this.stopMark(id)) return;',
    'if (!this.memory.pendingStops[id]) return;',
    [C],
  ],
  [
    'a read showing off drops the Turn off kept (the app may turn it on next)',
    APP,
    'if (channel.connected === true && channel.state?.on === false) this.dropStop(id);',
    '',
    [C],
  ],
  [
    'resend only after a read that left after the Turn off',
    APP,
    '      if (leftAt <= this.stopMark(id)) continue;',
    '',
    [C],
  ],
  [
    'a Turn off taken (2xx) is never sent again (decision of Louis, 2026-12-02)',
    APP,
    'if (stop.acked) {',
    'if (false) {',
    [C],
  ],
  [
    'the 2xx of the press marks the Turn off taken',
    APP,
    '      if (r.ok) {\n        this.ackStop(id, stop);',
    '      if (r.ok) {',
    [C],
  ],
  [
    'the 2xx of a resend marks the Turn off taken',
    APP,
    'if (r.ok) this.ackStop(id, stop);',
    '',
    [C],
  ],
  [
    'the 2xx of an older Turn off never marks a newer one',
    APP,
    '    stop.acked = true;',
    '    const last = this.memory.pendingStops[id];\n    if (last) last.acked = true;',
    [C],
  ],
  [
    'only a read that left after the 2xx accepts the turning on',
    APP,
    'if (leftAt <= (this.stopAcked.get(id) ?? -Infinity)) continue;',
    '',
    [C],
  ],
  [
    'a Turn off taken stays taken in /data',
    'src/store.js',
    'if (p.acked === true) out.pendingStops[id].acked = true;',
    '',
    [C],
  ],
  [
    'checked again right before the first byte',
    APP,
    "throw this.refusal('configChanged');\n        this.check(id, plan, state, epoch);",
    "throw this.refusal('configChanged');",
    [C],
  ],
  [
    'generation checked right before the first byte',
    APP,
    "        if (!this.current(generation)) throw this.refusal('configChanged');\n        this.check(id, plan, state, epoch);",
    '        this.check(id, plan, state, epoch);',
    [C],
  ],
  ['gate option read again before a garage door Close leaves', APP, 'recheck?.();', '', [C]],
  [
    'protective actions on a signal of their own',
    APP,
    'this.newClient(this.protectAbort.signal, config)',
    'this.newClient(this.abort.signal, config)',
    [C],
  ],
  [
    'garage door Close never sent twice either',
    APP,
    "if (maybe && action === 'CLOSE') break;",
    "if (maybe && action === 'CLOSE' && id === '7') break;",
    [C],
  ],
  ['close guard lasts 30 s', 'src/constants.js', 'closeGuard: 30_000,', 'closeGuard: 3000,', [C]],
  ['quota refuses commands', APP, "if (this.quotaSpent()) throw this.refusal('quota');", '', [C]],
  [
    'refused token refuses commands',
    APP,
    "if (this.blocked) throw this.refusal('tokenRefused');",
    '',
    [C],
  ],
  [
    'a 401 on a command never refuses the token',
    APP,
    "if (err?.kind === 'rate') this.pause(err);\n  }",
    "if (err?.kind === 'rate') this.pause(err);\n    if (err?.kind === 'unauth') this.refuseToken(this.config.token);\n  }",
    [C],
  ],
  ['kept Turn off dated in the future dropped', 'src/store.js', 'p.at <= now &&', '', [A]],
  [
    'a token saved is tried once despite a matching mark',
    APP,
    'if (fresh && c.token && this.memory.refused) {',
    'if (false) {',
    [A],
  ],
  [
    'offline channel refused',
    APP,
    "if (channel.connected !== true) throw this.refusal('offline');",
    '',
    [C],
  ],
  ['already as asked', APP, 'if (plan.wanted?.(channel.state)) {', 'if (false) {', [C]],
  ['color bounded', APP, 'value > 0xffffff', 'value > 0x2000000', [C]],
  ['position as % shut', APP, 'const shut = 100 - value;', 'const shut = value;', [C]],
  [
    'a 5xx of a command pauses nothing',
    APP,
    "if (err?.kind === 'rate') this.pause(err);",
    'if (pausing(err)) this.pause(err);',
    [C],
  ],
  [
    '401 refusal only as JSON',
    APP,
    "if (err?.kind === 'unauth' && err.envelope) {",
    "if (err?.kind === 'unauth') {",
    [A],
  ],
  [
    'no read while refused',
    APP,
    'if (this.readBlocker()) {\n      this.online = false;',
    'if (false) {\n      this.online = false;',
    [A],
  ],
  [
    'pause holds the reads',
    APP,
    '    if (this.paused()) {\n      await this.showStatus();\n      this.scheduleRead(generation, this.pauseLeft());',
    '    if (false) {\n      await this.showStatus();\n      this.scheduleRead(generation, this.pauseLeft());',
    [A],
  ],
  [
    'quota holds the reads',
    APP,
    '    if (this.quotaWaitLeft() > 0) {\n      await this.showStatus();\n      this.scheduleRead(generation, this.quotaWaitLeft());',
    '    if (false) {\n      await this.showStatus();\n      this.scheduleRead(generation, this.quotaWaitLeft());',
    [A],
  ],
  ['never sooner than the interval', APP, 'if (early > 0) {', 'if (false) {', [A]],
  [
    'nothing stale nor offline published',
    APP,
    'if (c.connected !== true || now - c.readAt > this.readInterval() + 60_000) continue;',
    'if (false) continue;',
    [A],
  ],
  [
    'only the listed actions',
    API,
    'if (!SUPLA_ACTIONS.includes(action) || !CHANNEL_ID.test(id)) {',
    'if (!CHANNEL_ID.test(id)) {',
    [X],
  ],
  ['no temperature without a value', API, 'v > -273 && v < 1000', 'v < 1000', [X]],
  [
    'an offline channel has no values',
    API,
    'state: connected === true ? stateOf(kind, s) : {},',
    'state: stateOf(kind, s),',
    [X],
  ],
  [
    'secrets masked in the texts of SUPLA',
    API,
    "for (const s of secrets) if (s) out = out.split(s).join('***');",
    '',
    [X],
  ],
  [
    'the secret alone masked too',
    API,
    "secrets: [token, token?.split('.')[0]]",
    'secrets: [token]',
    [X],
  ],
  [
    'a token-like run masked in the texts of SUPLA',
    API,
    ".replace(/[0-9A-Za-z+/=_-]{20,}/g, '***')",
    '',
    [X],
  ],
  [
    'another token clears the refusal kept',
    APP,
    'if (this.memory.refused) {\n        this.memory.refused = null;\n        this.saveSoon().catch(() => {});\n      }\n    }\n    this.abort',
    '}\n    this.abort',
    [A],
  ],
  [
    'token server: a public name (no IP, no localhost)',
    CFG,
    "if (labels.length < 2 || !/[a-z]/.test(top) || top === 'localhost') {",
    'if (false) {',
    [G],
  ],
  [
    'token to an HTTPS server only',
    CFG,
    "if (url.protocol !== 'https:') return { error: 'not-https' };",
    '',
    [G],
  ],
];

/** Equivalent mutants, with the reason (no test can tell them apart). */
export const EQUIVALENT = [];

function run(dir, tests, ms) {
  return new Promise((done) => {
    const { NODE_TEST_CONTEXT: _drop, ...env } = process.env;
    const child = spawn(process.execPath, ['--test', '--test-timeout=60000', ...tests], {
      cwd: dir,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
      done({ code: 'TIMEOUT', out });
    }, ms);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

async function main() {
  const base = process.argv[2];
  const filter = process.argv[3];
  if (!base) throw new Error('give your own temporary directory (mktemp -d)');
  const modules = join(base, 'node_modules');
  cpSync(join(REPO, 'node_modules'), modules, { recursive: true });
  // The unmodified suite first: a red baseline makes every mutant look killed.
  {
    const dir = mkdtempSync(join(base, 'baseline-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const { code } = await run(dir, ALL, 300_000);
      if (code !== 0) {
        console.log('baseline FAILED');
        rmSync(modules, { recursive: true, force: true });
        process.exitCode = 1;
        return;
      }
      console.log('baseline ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  let survived = 0;
  for (const [name, file, from, to, tests] of MUTANTS) {
    if (filter && !name.includes(filter)) continue;
    const dir = mkdtempSync(join(base, 'm-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const path = join(dir, file);
      const text = readFileSync(path, 'utf8');
      const n = text.split(from).length - 1;
      if (n !== 1) {
        console.log(`??       ${name}: ${n} matches`);
        survived += 1;
        continue;
      }
      writeFileSync(path, text.replace(from, to));
      const { code } = await run(dir, tests, 150_000);
      const killed = code !== 0 && code !== 'TIMEOUT';
      if (!killed) survived += 1;
      console.log(`${killed ? 'killed  ' : code === 'TIMEOUT' ? 'HANGS   ' : 'SURVIVED'} ${name}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  rmSync(modules, { recursive: true, force: true });
  for (const [name, , , why] of EQUIVALENT) console.log(`equiv.   ${name}: ${why}`);
  process.exitCode = survived > 0 ? 1 : 0;
}

if (process.argv[1] === new URL(import.meta.url).pathname) await main();
