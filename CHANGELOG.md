# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.3] - 2026-12-09

### Changed

- Cover: the official logo of SUPLA (with its trademark notice)

## [0.1.2] - 2026-12-02

### Changed

- A Turn off answered 2xx by SUPLA Cloud is never sent again by itself: when
  a later read shows the channel on, it was turned on again by someone else
  (SUPLA app, switch); the integration accepts it, forgets that Turn off and
  says so once in its status and log. A Turn off without a 2xx (not sent,
  429, 5xx, network, no answer) is still kept and sent again (3 times at
  most).

## [0.1.1] - 2026-12-02

### Added

- SUPLA Cloud (cloud.supla.org or self-hosted) through its API v3 with a
  personal access token, sent only to the server named inside the token, in
  HTTPS.
- Thermometers, humidity, pressure and opening sensors; lights (on/off,
  brightness, color); relays; roller shutters (open, close, stop, position);
  gates, garage doors and door locks (buttons).
- Turning a light or a relay off, stopping a shutter and closing a gate are
  never blocked; a Turn off not taken is kept in /data and sent again by the
  reads (3 times at most) until the channel reads off.
- Turning a relay on, opening a gate or a garage door (and closing a garage
  door) and opening a door lock each behind an option, off by default.
- Refused token kept as a short salted mark; 429 and 5xx pauses kept in /data;
  reads wait when the API quota of the account is nearly used.

[Unreleased]: https://github.com/LM1LC3N7/gladys-supla/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/LM1LC3N7/gladys-supla/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-supla/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-supla/releases/tag/v0.1.1
