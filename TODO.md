# TODO — SUPLA v1

Handoff document: what is done, what was decided, what comes next.

## Status

- [x] **Milestone 1 — core** (2026-12-02): API v3 client (HTTPS with the CA
      check of Node on the server named inside the token, Bearer token,
      bounded answers, quota headers, no redirection followed), Discovery of
      the channels, states, refusal mark, 429/5xx pause, quota waits,
      commands with options and protective actions, docs en/fr. Tested
      against the SDK's fake Gladys and a simulated SUPLA Cloud over HTTPS on
      127.0.0.1. **Never tested with a real account.** SUPLA Cloud self-hosted
      in a container (`SUPLA/supla-docker`) was not tried: the VM was
      ballooned (1.3 GB free) when the work started; the stack also needs a
      token made in its web UI and serves a self-signed certificate, which v1
      does not take.

## Decisions

- **Version 0.1.0** set by hand in `package.json`, `package-lock.json`, the
  manifest and the `docker_image` tag (`ghcr.io/lm1lc3n7/gladys-supla:0.1.0`).
  SDK `^0.16.1` (latest on npm on 2026-12-02).
- **Reference**: the OpenAPI description of SUPLA Cloud
  (`supla-api-docs-v3.yaml`, version 26.11.01, served by svr45.supla.org,
  read on 2026-12-02) and the wiki pages "Channel Functions states" and
  "Channel Actions". SUPLA Cloud is GPL: its API is called, its code never
  read nor ported. Notice in `THIRD_PARTY_NOTICES.md`.
- **Token and server**: a personal access token is `<secret>.<base64 of the
server address>` (seen in the wiki example `aHR0cHM6Ly9zdnIzLnN1cGxhLm9yZw==`
  = `https://svr3.supla.org`). The address is read from the token: HTTPS
  only, no user, no query, no path, a plain host name; the token goes to that
  server only, and only to a public host name: an IP address (also
  `2130706433`, `0`), a single label or `localhost` is refused (`bad-server`:
  no public authority signs them; review r1). Not documented as a rule by
  SUPLA: **to check with a real token**. Self-signed certificates (self-hosted) are not supported in v1.
- **Routes**: `GET /api/v3/channels?hasFunction=true&include=state,connected`
  (one request per read, never paged by SUPLA, 4 MB at most, 500 channels
  kept), `GET /api/v3/channels/<id>?include=state,connected` (commands,
  follow-ups), `PATCH /api/v3/channels/<id>` `{ action, ...params }` (202).
  `/users/current` is never read (it holds the e-mail).
- **Refusal**: only a 401 answered as JSON (`{ error }` of the OAuth server or
  `{ message }`) on the channel list. A 401 without JSON (a proxy), a 403
  (scope missing: doubling from the interval up to 1 h, status says so) and
  any 401/403 on a command never refuse the token. 16-bit salted mark in
  /data, lifted by the Test button and at once by another token saved. A
  token saved by the user (configUpdated) is always tried once, even when the
  mark matches (one chance in 65,536 for another token; review r1).
- **Quota**: `X-RateLimit-Limit/-Remaining/-Reset` (reset = Unix time,
  read against the Date of SUPLA), as the `apiRateLimit.status` of the user
  in the OpenAPI; **header names not confirmed** by the description (to check
  with a real account). ≤ 10 left: reads wait until the reset (1 min to 1 h);
  ≤ 3 left during that wait: commands (not protective) refused. A 429 pauses
  with Retry-After, else the reset, else 1 min, doubling up to 6 h; a 5xx on
  the read the same; a 5xx on a command fails that command only (never the
  other channels); a 429 on a command pauses.
- **Kinds handled** (`function.name`): THERMOMETER, HUMIDITY,
  HUMIDITYANDTEMPERATURE, PRESSURESENSOR, OPENINGSENSOR_* (gateway, gate,
  garage door, door, roller shutter, roof window, window), LIGHTSWITCH,
  DIMMER, RGBLIGHTING, DIMMERANDRGBLIGHTING, POWERSWITCH, STAIRCASETIMER,
  CONTROLLINGTHEROLLERSHUTTER, CONTROLLINGTHEGATE, CONTROLLINGTHEGARAGEDOOR,
  CONTROLLINGTHEGATEWAYLOCK, CONTROLLINGTHEDOORLOCK. A channel without
  `function.name` or of another function is left out (counted in the
  status). Thermostats (HVAC, heating) out of v1 (brief).
- **Values**: `hi: true` read as **closed** (opening sensor contact closed;
  the wiki does not say it: **to check**). Temperature ≤ -273 (SUPLA gives
  -275 without a value), humidity outside 0..100, pressure ≤ 0: unknown,
  never published. Shutter: `shut` (% closed) published as `position`
  = 100 - shut (Gladys: % open, as the Google openPercent trait of the core);
  calibrating, not calibrated, calibration lost or motor problem: unknown.
  A channel whose `connected` is not true publishes nothing.
- **Ids**: `supla-channel:<channel id>` (SUPLA's integer id). A function
  changed in SUPLA makes the commands refuse ("function changed": Scan and
  recreate); the Discovery shows the new kind.
- **Protective actions, never blocked**: Turn off (lights and relays), Stop
  (shutter), Close (gate). Errors in the texts of SUPLA are cleaned of the
  token and of its secret alone. Independent of options, pause, quota, refused token
  mark, offline channel, the read loop and other commands; refused only
  without a valid token in the configuration or when SUPLA answers an error.
  They leave at once (no read first), on a connection and an abort signal
  of their own (cut only when the container stops, never by the Test button
  nor another token saved; review r1), tried
  again 250 ms apart (4 attempts at most) within 3.5 s while they did not
  reach SUPLA. Turn off and Stop also when they may have left (harmless
  twice); **Close never** once it may have left (one more impulse on a gate
  without a sensor could open it again). A protective action bumps the
  channel's epoch: a command of that channel not sent yet is refused.
- **Turn off kept** (lights and relays, "état" stop): in /data before sending
  (never waited for), sent again by the reads of the list that left after
  its arrival (monotonic) and its last send while the channel reads on (one
  attempt per read, 3 at most, 10 min at most). Dropped when any read
  (list, command, follow-up, Test) that left after it shows it off, when
  SUPLA refuses it (4xx), or when a newer command of that channel is answered
  2xx by SUPLA and had left after the Turn off arrived and left; a 4xx, a 429,
  a redirection or no answer of that command keep it (fiche: in doubt, the
  stop goes; review r1). After a restart, it waits for the configuration (the
  token is only in Gladys) then the first read.
  Fiche rule "the resend does not target a movement the app started next":
  once read off, never sent again.
- **A Turn off taken is never sent again (decision of Louis, 2026-12-02)**:
  SUPLA gives no time of the last change, so a light turned on by the SUPLA
  app before any read shows it off cannot be told from a Turn off taken but
  not applied. Louis chose not to send again: a Turn off answered 2xx by
  SUPLA (first send or a resend) is marked `acked` in /data; a list read that
  left after that answer and shows the channel on drops it, with one note in
  the status and one log line ("turned on again elsewhere"). A Turn off
  without a 2xx (not sent, 429, 5xx, network, no answer) is kept and sent
  again as before (3 times at most): the stop is never blocked. Close of a
  gate unchanged (never sent again once it may have left).
- **Sensitive, off by default**: relay Turn on (`allow_relays`), gate and
  garage door Open (`allow_open_gates`), door/gateway lock Open
  (`allow_open_doors`), read on the configuration of the moment, again in
  `beforeSend`. **Garage door Close also needs `allow_open_gates`** (fiche:
  "porte à bascule : Fermer exige aussi l'option d'ouverture"); the brief says
  "fermer jamais bloqué" for gates: kept for CONTROLLINGTHEGATE only. To
  confirm with Louis.
- **Relays are `switch`/`binary`**: Off is the protective side (a "turn
  everything off" reaches it, as wanted), On needs the option. Gates, garage
  doors and locks are `button`/`push`, never switches. Lights are
  `light`/`binary` (no option).
- **Close guard**: after a Close of a gate or a garage door, its Open is
  refused 30 s (memory, and /data never waited for: a Close is never held
  by /data).
- **No config read yet** (getConfig() failing at the very start): the token
  lives only in Gladys, so nothing can be sent, protective actions included
  (refused "not configured"). After a reconnection whose getConfig() fails,
  the configuration of the run is kept and they go.
- **Other commands**: read the channel first (function, connection, state),
  "already as asked" sends nothing; one at a time per channel; checked again
  in `beforeSend`; acked within 3.5 s; follow-up reads at 3, 10, 30 s ("done"
  when the channel reads as asked, "not applied yet" else; a gate without a
  sensor and a lock: "taken, cannot be confirmed"). Values strict integers:
  brightness 0..100 (`brightness`, or `color_brightness` on RGBLIGHTING),
  color 0..0xFFFFFF, position 0..100 → `SHUT_PARTIALLY` with `percentage`
  = % shut (the wiki says "how much to shut": **to check**).
- **Categories**: `lighting`, `security`. No `keywords`, no `countries`.
- **Mutants**: 57 in `scripts/mutants.mjs` (29, plus the 7 guards found
  surviving by review r1 and the guards of its fixes, plus 6 for the Turn off
  taken), all killed.
- **CI**: `timeout-minutes` added to the jobs of `.github/workflows/ci.yml`
  (as gladys-digitalocean).
- Official logo (rule of Louis 2026-12-05): permitted. Logo = the SUPLA mark (white PNG, 57x60) of the header/footer of https://supla.org/en/, on a dark card; no brand rule or logo clause on the site. Owner: AC SOFTWARE sp. z o.o., operator of supla.org (read in https://supla.org/en/privacy-policy).

## Next

- Test with a real account and a self-hosted SUPLA Cloud: token format, the
  rate limit headers, `hi` = closed, `SHUT_PARTIALLY` direction, the 401/403
  bodies, the `connected` flags.
- Self-signed certificate of a self-hosted SUPLA Cloud (pinned fingerprint
  confirmed by the user).
- Thermostats (with bounds), electricity meters (`energy` rules), valves
  (protective close), facade blinds.

## Next patch

- Review supla-noresend-r1 minors (`_lots/lot26/reviews/supla-noresend-r1.md`): docs and the `onAgain` note should say that an acknowledged Off read back on may also be an Off the device did not apply; `src/app.js:1201` waits 250 ms for nothing after the last try of a resend.
