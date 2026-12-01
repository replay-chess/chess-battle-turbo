// Phase 9 personas (phase-09 plan 6.8; testing X4): the exact Play-hub states e2e specs lease from the pool —
// `challenge-cap` (no challenge links of its own), `ratings-fresh` (no rating rows, no games), `share-cap` (no position
// shares). The states are defined once in packages/db/seed/p09-persona-states.ts and written by
// packages/db/seed/p09-personas.ts (`writeP09Persona`); scripts/dev/personas.ts applies them after P1's billing UPDATE,
// P3's game clear (ratings-fresh) and P4's / P5's state. Pool users and S only: the shared letters A–R are never reset.
// Pure module: no Prisma import, so unit tests and Playwright can load it.
import { P09_PERSONA_STATES, type P09PersonaName } from "@repo/db/seed/p09-persona-states";
import { P01_PERSONAS, type Persona } from "./p01";
import type { P03Persona } from "./p03";

export type P09Persona = P03Persona & {
  /** The P9 state `writeP09Persona` applies (after P3 cleared the user's games, when the state says so). */
  p09: P09PersonaName;
};

export const P09_PERSONAS = Object.fromEntries(
  Object.values(P09_PERSONA_STATES).map((s) => {
    const persona: P09Persona = {
      name: s.name,
      phase: 9,
      description: s.description,
      state: s.states[0],
      // Every P9 persona is an entitled member: the Play hub, challenges and shares are member features.
      billing: P01_PERSONAS.member.billing,
      games: { clear: s.clearGames, fixtures: [] },
      p09: s.name,
    };
    return [s.name, persona];
  }),
) as Record<P09PersonaName, P09Persona>;

export function isP09Persona(p: Persona): p is P09Persona {
  return "p09" in p;
}
