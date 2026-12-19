// Phase 12 personas (phase-12 plan 6.9, 12 "Users"; testing X4; interface check D-C): the admin login the admin and
// tournament specs use, and the lapsed reader of D12-9. The states are defined once in
// packages/db/seed/p12-persona-states.ts and written by packages/db/seed/p12-personas.ts; scripts/dev/personas.ts runs
// `clearP12State` (users.role back to USER) on every reset before the Clerk claim sync, and `writeP12Persona` for a P12
// persona after it.
//
//   p12-admin    leasePersona("p12-admin"): an active member whose LOCAL users.role is ADMIN (pool users 01-04 on a
//                local Postgres only; the writer refuses any other target). Replaces the plan's E2E_ADMIN_EMAIL login
//                until the owner provisions one (stage B). Its Clerk claim stays `role: USER`: admin checks read the
//                database role. Sign in with the pool user's email (`poolEmail(slot)`) like every leased persona.
//   p12-lapsed   leasePersona("p12-lapsed"): P1's `lapsed` billing (ended 10 days ago); lists, lobbies, arenas and
//                results stay readable, joining is paywalled (D18 renew target).
//
// Pure module: no Prisma import.
import { P12_PERSONA_STATES, type P12Billing, type P12PersonaName } from "@repo/db/seed/p12-persona-states";
import { PERSONA_LETTER, POOL_SIZE, letterEmail, poolEmail } from "../fixtures/users";
import { P01_PERSONAS, type BillingColumns, type Persona } from "./p01";

export type P12Persona = Persona & {
  /** The P12 state `writeP12Persona` applies after the reset's Clerk claim sync. */
  p12: P12PersonaName;
};

const BILLING: Record<P12Billing, (now: Date) => BillingColumns> = {
  member: P01_PERSONAS.member.billing,
  lapsed: P01_PERSONAS.lapsed.billing,
};

export const P12_PERSONAS = Object.fromEntries(
  Object.values(P12_PERSONA_STATES).map((s) => {
    const persona: P12Persona = {
      name: s.name,
      phase: 12,
      description: s.description,
      state: s.states[0],
      billing: BILLING[s.billing],
      p12: s.name,
    };
    return [s.name, persona];
  }),
) as Record<P12PersonaName, P12Persona>;

export function isP12Persona(p: Persona): p is P12Persona {
  return "p12" in p;
}

type Env = Record<string, string | undefined>;

/** The persona target's slot: its pool number, or `S`. Throws for an email that is neither a pool user nor S. */
export function p12Slot(email: string, env: Env = process.env): number | "S" {
  const e = email.toLowerCase();
  if (letterEmail(PERSONA_LETTER, env).toLowerCase() === e) return "S";
  for (let n = 1; n <= POOL_SIZE; n++) if (poolEmail(n, env).toLowerCase() === e) return n;
  throw new Error(`${email} is not a pool user or S`);
}
