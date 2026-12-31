// The (app) layout's consent seed (phase-11 plan §5.2 S21: "the (app) layout reads rc_consent on the server to SSR the
// in-flow bar, no CLS"; verify-2 UI M3, plan m1). Server only. For a signed-in viewer on a NEXT_PUBLIC_CONSENT_BAR
// build:
//   cookie  the request carries a valid rc_consent: nothing to do (no read);
//   stored  no cookie, but the account has a stored choice (one indexed read, the same as GET /api/consent): the page
//           adopts it at once (components/consent/ConsentAppSeed.tsx ConsentSeed), so the bar never mounts and the
//           client never asks;
//   ask     neither: the bar will show; the app shell renders its room (ConsentSlotReserve) on the server, so the live
//           bar takes that room instead of moving the page.
import type { StoredConsent } from "./client";
import { CONSENT_COOKIE, parseConsent } from "./cookie";

export type ConsentSeed = { kind: "cookie" } | { kind: "stored"; stored: StoredConsent } | { kind: "ask" };

export type ConsentSeedDeps = {
  cookieValue: () => Promise<string | undefined>;
  stored: (userId: bigint) => Promise<StoredConsent | null>;
};

const defaultDeps: ConsentSeedDeps = {
  cookieValue: async () => {
    const { cookies } = await import("next/headers");
    return (await cookies()).get(CONSENT_COOKIE)?.value;
  },
  stored: async (userId) => {
    const [{ getStoredConsent }, { prisma }] = await Promise.all([import("@/lib/data/consent.server"), import("@/lib/prisma")]);
    const doc = await getStoredConsent(prisma, userId);
    return doc ? { v: 1, analytics: doc.analytics, replay: doc.replay, marketing: doc.marketing, at: doc.at, source: doc.source } : null;
  },
};

export async function consentSeedFor(userId: bigint, deps: ConsentSeedDeps = defaultDeps): Promise<ConsentSeed> {
  if (parseConsent(await deps.cookieValue())) return { kind: "cookie" };
  const stored = await deps.stored(userId);
  return stored ? { kind: "stored", stored } : { kind: "ask" };
}
