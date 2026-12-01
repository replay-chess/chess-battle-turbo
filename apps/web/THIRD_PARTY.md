# Third-party code in apps/web

Packages whose licence the owner asked to record when they were added (phase plans §7.11 "Third-party additions").
Every entry is pinned to an exact version in `apps/web/package.json`; a version change updates this file.

| Package | Version | Licence | Copyright | Used for | Loaded |
|---|---|---|---|---|---|
| [`uqr`](https://github.com/unjs/uqr) | 0.1.3 | MIT | © Project Nayuki; © 2023 Anthony Fu | The challenge link's QR code on the creator's share page `/play/friend/<code>` (phase-09 plan §4.4, §7.11): `encode()` → an inline SVG of the module grid (`features/play/challenge/QrCode.tsx`) | Dynamically imported on that page only, never in the shared or first-load bundle |

The full licence texts ship inside each package (`node_modules/<name>/LICENSE`). None of them is AGPL or GPL, so the
licence gate (`license-checker --failOn "AGPL;GPL"`, feasibility LIC-4) passes.
