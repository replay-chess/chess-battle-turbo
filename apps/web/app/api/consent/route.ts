// A4 `PUT /api/consent` and A4g `GET /api/consent` (phase-11 plan §7.1, §7.3 A4, D6–D8; owner WP-G).
//
// PUT (auth optional, 1 KB, `consent-burst` 10/60 s per IP, natural idempotency: last write wins):
//   1. anonId = the body's, else the existing cookie's, else a new one (16 characters);
//   2. proof (lib/data/consent.server.ts): signed in → a consent_records row with the user id (+ the stored choice);
//      signed out → a row with the anonId only when a category is on (a rejection writes nothing, D7);
//   3. Set-Cookie rc_consent=v1:<a>:<r>:<m>:<unixSec>:<anonId> (one year, Path=/, SameSite=Lax, Secure on https,
//      readable by the client); the client wrote the same cookie before calling, this one is authoritative;
//   4. `{ data: { consent } }`; after the response, the Sentry metric consent.choice{method} (no ids).
// GET (auth optional): signed out → `{ consent: null }` without touching the database; signed in → the stored choice
//   (one indexed read, lib/consent/stored-choice.server.ts). ConsentRoot calls it only when the cookie is missing on a
//   signed-in device.
// Both are `no-store`. CSRF: the P1 middleware refuses a cross-site PUT (Sec-Fetch-Site / Origin).
import { consentEndpoints } from "@repo/contracts/http/registry";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import {
  choiceOf,
  consentCookieOf,
  consentSetCookie,
  readConsent,
} from "@/lib/consent/cookie";
import {
  countryOf,
  getStoredConsent,
  recordConsent,
} from "@/lib/data/consent.server";
import { cookieSecureFor } from "@/lib/onboarding/claim-cookie";
import { prisma } from "@/lib/prisma";
import { withSentry } from "@/lib/sentry/lazy";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const PUT = behindSwitch(
  "consentBar",
  route(consentEndpoints.put, async (ctx) => {
    const body = ctx.body;
    const viewer = ctx.viewer;
    const existing = readConsent(ctx.req.headers.get("cookie"));
    const choice = choiceOf(body);
    const cookie = consentCookieOf(choice, {
      nowMs: ctx.now.getTime(),
      anonId: body.anonId ?? existing?.anonId ?? null,
    });

    const { consent } = await recordConsent(prisma, {
      userId: viewer?.id ?? null,
      choice,
      method: body.method,
      source: body.source,
      anonId: viewer ? null : cookie.anonId,
      country: countryOf(ctx.req.headers.get("x-vercel-ip-country")),
      now: ctx.now,
    });
    ctx.timing.mark("write");

    const method = body.method;
    ctx.after(() =>
      withSentry((Sentry) =>
        Sentry.metrics.count("consent.choice", 1, { attributes: { method } }),
      ),
    );

    return respondWith(
      { consent },
      {
        headers: {
          "Set-Cookie": consentSetCookie(cookie, {
            secure: cookieSecureFor(ctx.req.url),
          }),
        },
      },
    );
  }),
);

export const GET = behindSwitch(
  "consentBar",
  route(consentEndpoints.get, async (ctx) => {
    const viewer = ctx.viewer;
    if (!viewer) return { consent: null };
    return { consent: await getStoredConsent(prisma, viewer.id) };
  }),
);
