// Phase 8 personas (phase-08 plan 6.6; testing X4): the Learn states e2e specs lease — learn-fresh,
// learn-lesson-progress, learn-opening-due, learn-legend-unfinished and learn-caughtup-fork. The states are defined once
// in packages/db/seed/p08-persona-states.ts and written by packages/db/seed/p08-personas.ts (`writeP08Persona`);
// scripts/dev/personas.ts applies them after P1's billing UPDATE, P3's game clear, P4's state and P5's state
// (learn-caughtup-fork carries P5's `bank-caughtup`). Pure module: no Prisma import, so Playwright can load it.
import { P08_PERSONA_STATES, type P08PersonaName } from "@repo/db/seed/p08-persona-states";
import { P01_PERSONAS, type Persona } from "./p01";
import type { P03Persona } from "./p03";

export type P08Persona = P03Persona & {
  /** The P8 state `writeP08Persona` applies. */
  p08: P08PersonaName;
  /** A P5 pool state written first (learn-caughtup-fork). */
  p05?: "bank-caughtup";
};

export const P08_PERSONAS = Object.fromEntries(
  Object.values(P08_PERSONA_STATES).map((s) => {
    const persona: P08Persona = {
      name: s.name,
      phase: 8,
      description: s.description,
      state: s.states[0],
      billing: P01_PERSONAS.member.billing,
      // Every P8 reset starts from no games (an unfinished legend game is written by the P8 writer itself).
      games: { clear: true, fixtures: [] },
      p08: s.name,
      ...(s.p05 ? { p05: s.p05 } : {}),
    };
    return [s.name, persona];
  }),
) as Record<P08PersonaName, P08Persona>;

export function isP08Persona(p: Persona): p is P08Persona {
  return "p08" in p;
}
