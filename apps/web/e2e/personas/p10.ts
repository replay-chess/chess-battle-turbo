// Phase 10 personas (phase-10 plan 6.10; testing X4; build plan WP0-SCHEMA): the account, membership and notification
// states P10's e2e specs lease from the pool. The states are defined once in packages/db/seed/p10-persona-states.ts
// and written by packages/db/seed/p10-personas.ts (`writeP10Persona`); scripts/dev/personas.ts applies them after P1's
// billing UPDATE, P3's game clear and the P4-P9 states, and runs `clearP10State` on every other reset.
//
//   p10-profile, p10-rival      profile-own / profile-other (lease p10-profile at slot 0, then p10-rival at slot 1:
//                                the rival's 6 games are played against its slot partner, the p10-profile user)
//   p10-username, p10-export    account-username / account-export
//   p10-notify                  notifications, notif-prompt, reminders
//   p10-trial, p10-paid-monthly, p10-pastdue, p10-paused, p10-switching   membership-*
//   p10-training                settings-training
//   p10-delete                  account-delete (the deletion fixture; one game against its slot partner)
//
// The billing columns come from P1's personas (p01.ts); `switching` is the member yearly, the period ending in 200
// days (the P10 writer schedules the switch to monthly at that instant). Pool users and S only (rival and delete need
// a pool user: they play the slot partner); pool users 17-24 are refused (staging seed). Pure module: no Prisma import.
import { P10_PERSONA_STATES, P10_SWITCH, p10PartnerSlot, type P10Billing, type P10PersonaName } from "@repo/db/seed/p10-persona-states";
import { PERSONA_LETTER, POOL_SIZE, letterEmail, poolEmail } from "../fixtures/users";
import { P01_PERSONAS, type BillingColumns, type Persona } from "./p01";
import type { P03Persona } from "./p03";

export type P10Persona = P03Persona & {
  /** The P10 state `writeP10Persona` applies (after P3 cleared the user's games, when the state says so). */
  p10: P10PersonaName;
};

const BILLING: Record<P10Billing, (now: Date) => BillingColumns> = {
  member: P01_PERSONAS.member.billing,
  trial5: P01_PERSONAS.trial5.billing,
  payment_banner: P01_PERSONAS.payment_banner.billing,
  switching: (now) => ({
    ...P01_PERSONAS.member.billing(now),
    planInterval: "year",
    currentPeriodEnd: new Date(now.getTime() + P10_SWITCH.periodEndInMs),
  }),
};

export const P10_PERSONAS = Object.fromEntries(
  Object.values(P10_PERSONA_STATES).map((s) => {
    const persona: P10Persona = {
      name: s.name,
      phase: 10,
      description: s.description,
      state: s.states[0],
      billing: BILLING[s.billing],
      games: { clear: s.clearGames, fixtures: [] },
      p10: s.name,
    };
    return [s.name, persona];
  }),
) as Record<P10PersonaName, P10Persona>;

export function isP10Persona(p: Persona): p is P10Persona {
  return "p10" in p;
}

type Env = Record<string, string | undefined>;

/**
 * The persona target's slot (pool number, or `S`) and, for a pool user, its slot partner (the other slot of the same
 * Playwright worker). Throws for an email that is neither a pool user nor S.
 */
export function p10Slots(email: string, env: Env = process.env): { slot: number | "S"; partner: { slot: number; email: string } | null } {
  const e = email.toLowerCase();
  if (letterEmail(PERSONA_LETTER, env).toLowerCase() === e) return { slot: "S", partner: null };
  for (let n = 1; n <= POOL_SIZE; n++) {
    if (poolEmail(n, env).toLowerCase() === e) {
      const p = p10PartnerSlot(n);
      return { slot: n, partner: p <= POOL_SIZE ? { slot: p, email: poolEmail(p, env) } : null };
    }
  }
  throw new Error(`${email} is not a pool user or S`);
}
