// The outside parties of POST /api/contact, behind one seam so the contract test can stand in for them (phase-11 plan
// §12.2: "BotID isBot (mocked) → 403"); everything else in the route runs for real. Server only.
//
// - botCheck: Vercel BotID's `checkBotId()` on Vercel; off Vercel (local `next dev` / `next start`, CI) there is no
//   BotID service to ask (the library would throw for a missing OIDC token), so the request counts as human.
// - db: the app's Prisma client through rawDb() (signatures §13.7: every web Prisma.Sql caller).
// - deliver: lib/support/contact.server.ts `deliverSupportRequest` with Resend (or the dry-run hook), reporting a
//   failed send to Sentry by its code only (no content).
import type { SupportDb, DeliveryResult } from "./contact.server";

export type BotVerdict = { isBot: boolean };

export type ContactRouteDeps = {
  botCheck(): Promise<BotVerdict>;
  db(): Promise<SupportDb>;
  deliver(id: bigint): Promise<DeliveryResult>;
};

async function defaultBotCheck(): Promise<BotVerdict> {
  if (process.env.VERCEL !== "1") return { isBot: false };
  const { checkBotId } = await import("botid/server");
  const v = await checkBotId();
  return { isBot: v.isBot };
}

async function defaultDb(): Promise<SupportDb> {
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  return rawDb(prisma);
}

async function defaultDeliver(id: bigint): Promise<DeliveryResult> {
  const [{ deliverSupportRequest }, { withSentry }] = await Promise.all([
    import("./contact.server"),
    import("@/lib/sentry/lazy"),
  ]);
  return deliverSupportRequest(id, {
    db: await defaultDb(),
    env: process.env,
    now: () => new Date(),
    report: (code) =>
      withSentry((Sentry) => {
        Sentry.captureMessage("contact_send_failed", { level: "warning", tags: { code } });
        Sentry.metrics.count("contact.failed", 1, { attributes: { code } });
      }),
    sent: () => withSentry((Sentry) => Sentry.metrics.count("contact.sent", 1)),
  });
}

const DEFAULTS: ContactRouteDeps = { botCheck: defaultBotCheck, db: defaultDb, deliver: defaultDeliver };

let current: ContactRouteDeps = DEFAULTS;

export function contactRouteDeps(): ContactRouteDeps {
  return current;
}

/** Tests only: replace some deps; returns the restore function. */
export function setContactRouteDeps(overrides: Partial<ContactRouteDeps>): () => void {
  const prev = current;
  current = { ...current, ...overrides };
  return () => {
    current = prev;
  };
}
