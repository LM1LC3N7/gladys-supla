# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** for SUPLA Cloud: a Node.js service
(Node 22+, ESM, no build step) that runs in its own sandboxed Docker container
and talks to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency, and to the SUPLA Cloud named inside the token
(API v3).

## Commands

```bash
npm install
gi test                                     # or npm test (node --test --test-timeout=60000)
gi ci                                       # format, lint, Node 24 and 22, Docker, store validator
node --test test/commands.test.js           # one file
memcap node scripts/mutants.mjs "$(mktemp -d)"   # mutation checks of the guards
node scripts/cover.mjs cover.png            # the cover (800x534)
```

## Architecture

```
index.js            SDK wiring only
src/handlers.js     the SDK handlers (shared with the tests)
src/app.js          the app: lifecycle, reads, quota, pauses, Discovery, states, commands
src/api.js          the HTTPS client of the API v3 and the strict parsers
src/config.js       the configuration, normalized; the server read from the token
src/devices.js      the device blueprints (one per channel kind) and external ids
src/store.js        /data (refusal mark, pause, last read, close guards, Turn offs kept)
src/constants.js    paths, functions, actions, timings, limits, keys
src/i18n.js         every text users read (en, fr)
test/helpers/       the simulated SUPLA Cloud (fakeSupla.js) and the setup on the fake Gladys
test/kit/           the clocks and certificates of gladys-testkit
```

- The token travels only in `Authorization: Bearer` to the server named in
  its second part (base64), in HTTPS with the CA check of Node.
- A 401 answered as JSON on the channel list refuses the token (16-bit mark
  in /data); a 401 without JSON, a 403, or a 401/403 on a command never does.
- Clocks: monotonic for every decision; wall time only for /data; the Date
  header of SUPLA for the quota reset.

## Rules

- **SUPLA Cloud is GPL**: its API is called from its OpenAPI description;
  its code is never read, copied nor ported.
- **External ids are forever**: `supla-channel:<channel id>` and the feature
  keys of `src/constants.js` (FEATURES), built with `gladys.externalIds`.
- **Only the listed actions** (`SUPLA_ACTIONS`): never TOGGLE, OPEN_CLOSE,
  COPY nor any change of the account.
- **Protective actions are never blocked** (Turn off, Stop, Close of a gate);
  sensitive ones stay off by default behind their option; gates, garage
  doors and locks are buttons, never switches.
- **A device published again never loses a feature** (`withCreatedFeatures`).
- **The container rootfs is read-only**: write only under `/data`.
- **Versions belong to the Release workflow**; `test/manifest.test.js` checks
  that package.json, the lock and the manifest agree.
- **Changelog**: every user-visible change under `## [Unreleased]`.
- **User-facing text** is bilingual (English and French), docs included.
