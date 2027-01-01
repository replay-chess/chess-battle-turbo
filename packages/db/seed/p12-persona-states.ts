// Phase 12 persona states (phase-12 plan 6.9 persona part, 12 "Users"; testing X4; interface check D-C): the exact
// account states P12's e2e specs lease from the pool. Pure data: no Prisma import, so Playwright and the web's persona
// registry (apps/web/e2e/personas/p12.ts) can load it. The writer is ./p12-personas.ts (`writeP12Persona`), applied by
// apps/web/scripts/dev/personas.ts after P1's billing UPDATE and the P3-P10 states; `clearP12State` runs on every reset.
//
//   p12-admin    an active member whose LOCAL users.role is ADMIN: the admin console (/admin/**, ADM-*) and the admin
//                tournament API that the tournament specs create their arenas through. It replaces the plan's
//                dedicated E2E_ADMIN_EMAIL login, which this build may not create in Clerk (D-C). Only pool users
//                01-08 (never 17-24, never a shared letter, never S) and only on a local Postgres: the writer refuses
//                any other target, so no real account is ever made an admin outside the local database. The ADMIN
//                role is written AFTER the reset's Clerk claim sync, so the Clerk development instance keeps
//                `role: USER` for the pool user: every admin check reads the database role (route() `auth: "admin"`,
//                the admin pages), never the claim.
//   p12-lapsed   a paid member whose subscription ended 10 days ago (P1 `lapsed`): the tournaments list's `free` copy,
//                watch-only arenas (D12-9) and the join page's `paywalled` state with the D18 renew target.
//
// Every P12 persona is exact for the one P12 users column a reset touches: `clearP12State` puts users.role back to USER
// on EVERY reset (a pool user leased as p12-admin by an earlier spec never stays an admin). Tournament rows are not
// persona state: each spec creates its own arena through the admin API and removes it through TH-2 (plan 12.3).

export const P12_PERSONA_NAMES = ["p12-admin", "p12-lapsed"] as const;
export type P12PersonaName = (typeof P12_PERSONA_NAMES)[number];

/** P1's billing persona a P12 persona starts from (apps/web/e2e/personas/p01.ts). */
export type P12Billing = "member" | "lapsed";
/** users.role ("Role" enum). */
export type P12Role = "ADMIN" | "USER";

export interface P12PersonaState {
  name: P12PersonaName;
  description: string;
  /** Design states (docs/qa/design-states.json `Board.state`) the persona is the starting point for. */
  states: readonly string[];
  billing: P12Billing;
  /** users.role the writer leaves (ADMIN only on a local Postgres and pool users 01-08). */
  role: P12Role;
}

export const P12_PERSONA_STATES: Readonly<Record<P12PersonaName, P12PersonaState>> = Object.freeze({
  "p12-admin": {
    name: "p12-admin",
    description: "Active member with the ADMIN role in the LOCAL database only (pool users 01-08): the admin console and API",
    states: [
      "V4Admin.default",
      "V4AdminPositions.default",
      "V4AdminLegends.default",
      "V4AdminTournaments.default",
      "V4AdminTournamentCreate.default",
    ],
    billing: "member",
    role: "ADMIN",
  },
  "p12-lapsed": {
    name: "p12-lapsed",
    description: "Paid member whose subscription ended 10 days ago: tournaments readable, joining paywalled (D12-9)",
    states: ["V4Tournaments.free", "V4TournamentJoin.paywalled"],
    billing: "lapsed",
    role: "USER",
  },
});

export function isP12PersonaName(name: string): name is P12PersonaName {
  return (P12_PERSONA_NAMES as readonly string[]).includes(name);
}

export function getP12PersonaState(name: string): P12PersonaState {
  if (!isP12PersonaName(name)) throw new Error(`unknown P12 persona "${name}" (known: ${P12_PERSONA_NAMES.join(", ")})`);
  return P12_PERSONA_STATES[name];
}

/**
 * The pool users the ADMIN role may be written to (D-C): the two slots of each of CI's 4 Playwright workers. It was 1-4
 * (2 workers), so the @smoke step's third and fourth workers could not lease p12-admin (regression:
 * p12-admin-four-workers, CI run 53052466359).
 */
export const P12_ADMIN_POOL = { from: 1, to: 8 } as const;
/** Pool users 17-24 hold the staging seed: no P12 persona is ever written to them. */
export const P12_FORBIDDEN_POOL = { from: 17, to: 24 } as const;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Why a P12 persona may not be written to (`slot`, `host`), or null when it may. Pure: the writer and the tests call it.
 *   - pool users 17-24 (the staging seed) are refused for every P12 persona;
 *   - the ADMIN role needs a pool user 01-08 (not S, not a letter) and a loopback Postgres host (never the Neon dev
 *     endpoint, which personas.ts otherwise accepts: no real account becomes an admin outside the local database).
 */
export function p12TargetRefusal(state: Pick<P12PersonaState, "name" | "role">, slot: number | "S", host: string): string | null {
  if (typeof slot === "number" && slot >= P12_FORBIDDEN_POOL.from && slot <= P12_FORBIDDEN_POOL.to) {
    return `pool user ${slot} holds the staging seed (${P12_FORBIDDEN_POOL.from}-${P12_FORBIDDEN_POOL.to}); P12 personas never touch it`;
  }
  if (state.role !== "ADMIN") return null;
  if (slot === "S" || !Number.isInteger(slot) || slot < P12_ADMIN_POOL.from || slot > P12_ADMIN_POOL.to) {
    return `${state.name} runs on pool users ${P12_ADMIN_POOL.from}-${P12_ADMIN_POOL.to} only (got ${slot})`;
  }
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    return `${state.name} writes the ADMIN role to a local Postgres only (target host ${host || "unknown"})`;
  }
  return null;
}
