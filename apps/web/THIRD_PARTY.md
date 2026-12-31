# Third-party code in apps/web

Packages whose licence the owner asked to record when they were added (phase plans §7.11 "Third-party additions").
Every entry is pinned to an exact version in `apps/web/package.json`; a version change updates this file.

| Package | Version | Licence | Copyright | Used for | Loaded |
|---|---|---|---|---|---|
| [`uqr`](https://github.com/unjs/uqr) | 0.1.3 | MIT | © Project Nayuki; © 2023 Anthony Fu | The challenge link's QR code on the creator's share page `/play/friend/<code>` (phase-09 plan §4.4, §7.11): `encode()` → an inline SVG of the module grid (`features/play/challenge/QrCode.tsx`) | Dynamically imported on that page only, never in the shared or first-load bundle |
| [`aws4fetch`](https://github.com/mhart/aws4fetch) | 1.0.20 | MIT | © 2018 Michael Hart | AWS Signature V4 for the presigned R2 URLs (phase-10 plan D12): the avatar upload PUT (ME-8, `lib/services/profile.ts`) and the data-export download GET (ME-13c, `lib/services/export.ts`) through `lib/r2/presign.ts`, instead of `@aws-sdk/client-s3` in web routes | Server only (route handlers); never in a client chunk |

Phase 10 also added worker-only packages to `apps/analysis-worker` (`web-push` 3.6.7 MPL-2.0, `archiver` 7.0.1 MIT,
`@aws-sdk/lib-storage` 3.1159.0 Apache-2.0; their types as dev dependencies). They never reach `apps/web`; the worker's
production tree is covered by its licence gate (`apps/analysis-worker/NOTICE`, "npm dependencies"). `web-push` is
MPL-2.0 (file-level copyleft), used unmodified as a dependency.

The full licence texts ship inside each package (`node_modules/<name>/LICENSE`). None of them is AGPL or GPL, so the
licence gate (`license-checker --failOn "AGPL;GPL"`, feasibility LIC-4) passes.
