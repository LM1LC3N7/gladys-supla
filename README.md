# gladys-supla

A [Gladys Assistant](https://gladysassistant.com) external integration for **SUPLA Cloud**
(cloud.supla.org or self-hosted): thermometers, humidity, pressure and opening sensors, lights (on/off,
brightness, color), relays, roller shutters, gates, garage doors and door locks, through the API v3 of
SUPLA Cloud with a personal access token. SUPLA and its logo are trademarks of AC SOFTWARE sp. z o.o. This integration is unofficial and is not affiliated with SUPLA or AC SOFTWARE sp. z o.o., nor endorsed or sponsored by either. Never tested with a real
device.

- The token is sent only to the server named inside it (its second part, in base64), in HTTPS with the CA
  check of Node; never logged, never in /data, a status nor an error.
- Turning a light or a relay off, stopping a shutter and closing a gate are never blocked.
- Turning a relay on, opening a gate or a garage door (closing a garage door too) and opening a door lock
  are each behind an option, off by default; gates, garage doors and locks are buttons, never switches.
- Thermostats are not handled in this version.

User documentation: [`docs/en.md`](docs/en.md), [`docs/fr.md`](docs/fr.md).

## Development

```bash
npm install
gi test    # or: npm test (node --test --test-timeout=60000)
gi ci      # format, lint, tests on Node 24 and 22, Docker build, store validator
```

The tests run against the SDK's fake Gladys and a simulated SUPLA Cloud on 127.0.0.1 (HTTPS with a test
certificate given as the CA), never the network. `node scripts/mutants.mjs "$(mktemp -d)"` breaks each guard
in a copy and checks a test fails. See `CLAUDE.md` for the architecture and the rules, `TODO.md` for the
decisions and what comes next.

## License

Apache-2.0 (`LICENSE`). Written from the API description of SUPLA Cloud (GPL); no code of it is copied,
ported nor read. See `THIRD_PARTY_NOTICES.md`.
