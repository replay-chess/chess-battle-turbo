// Phase 7 personas (phase-07 plan 6.6, 1.2 T8/T9/T14, 12.5; testing X4): the coach states e2e specs lease and the
// owner's manual test resets (`coach-member`, `coach-fresh`, `coach-capped`, `coach-month-capped`,
// `coach-trial-capped`, `coach-lapsing`). The states (membership, the G-01 game and its review text, the coach thread,
// the fair-use meter on the member's local days) are defined once in packages/db/seed/p07-persona-states.ts and written
// by packages/db/seed/p07-personas.ts (`writeP07Persona`); scripts/dev/personas.ts applies them after P1's billing
// UPDATE, P3's game clear and the P4/P5 clears. Pure module: no Prisma import, so unit tests and Playwright can load it.
import { getP07PersonaState, P07_PERSONA_NAMES, p07Billing, type P07PersonaName } from "@repo/db/seed/p07-persona-states";
import type { Persona } from "./p01";
import type { P03Persona } from "./p03";

export type P07Persona = P03Persona & {
  /** The P7 state `writeP07Persona` applies (it writes the G-01 game itself, so P3 only clears the user's games). */
  p07: P07PersonaName;
};

export const P07_PERSONAS = Object.fromEntries(
  P07_PERSONA_NAMES.map((name) => {
    const s = getP07PersonaState(name);
    const persona: P07Persona = {
      name,
      phase: 7,
      description: s.description,
      state: s.states[0],
      billing: (now) => p07Billing(s, now),
      // Every P7 reset starts from no games; the writer then puts the G-01 game back (deterministic ref).
      games: { clear: true, fixtures: [] },
      p07: name,
    };
    return [name, persona];
  }),
) as Record<P07PersonaName, P07Persona>;

export type { P07PersonaName };

export function isP07Persona(p: Persona): p is P07Persona {
  return "p07" in p;
}
