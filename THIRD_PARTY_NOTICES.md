# Third-party notices

## SUPLA Cloud API (reference only)

This integration calls the HTTP API of SUPLA Cloud (version 3), as described by
the OpenAPI document every SUPLA Cloud serves at `/api-docs`
(https://cloud.supla.org/api-docs/docs.html, file `supla-api-docs-v3.yaml`, read
on 2026-12-02), and the wiki pages "Channel Functions states" and "Channel
Actions" of the SUPLA Cloud repository (https://github.com/SUPLA/supla-cloud/wiki).

SUPLA Cloud itself is published under the GNU GPL. No code is copied from it,
ported or read: the integration is an API client written from the API
description only, and talks to SUPLA Cloud over HTTPS as any other client does.

SUPLA and its logo are trademarks of AC SOFTWARE sp. z o.o. This integration is unofficial and is not affiliated with SUPLA or AC SOFTWARE sp. z o.o., nor endorsed or sponsored by either.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), installed by npm in the
  image with its own license file.
