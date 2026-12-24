// Who is who among the E2E users (registry: apps/web/e2e/fixtures/users.ts) and which team uses which letter tonight.
import { env, RigError } from "./env";

export const TEAMS: Record<string, string> = {
  A: "shell",
  B: "account",
  C: "home-train",
  D: "play",
  E: "game",
  F: "review",
  G: "learn",
  H: "profile",
};
export const OPPONENTS = "IJKLMNOP".split("");
export const LETTERS = "ABCDEFGHIJKLMNOPQRS".split("");
export const MEMBERS = "ABCDEFGHIJKLMNOP".split("");

export function useOf(letter: string): string {
  if (TEAMS[letter]) return `team ${TEAMS[letter]}`;
  if (OPPONENTS.includes(letter)) return "spare opponent";
  if (letter === "Q") return "read only: trial already used";
  if (letter === "R") return "read only: non-member, never had a trial";
  if (letter === "S") return "persona user (rig reset S --persona …)";
  return "";
}

export function letterOf(arg: string | undefined): string {
  const l = (arg ?? "").toUpperCase();
  if (!LETTERS.includes(l)) throw new RigError(`expected an E2E user letter ${LETTERS[0]}–${LETTERS.at(-1)}, got "${arg ?? ""}"`, 2);
  return l;
}

/** Only registered E2E addresses are ever looked up, whatever the env file says. */
export function emailOf(letter: string): string {
  const email = env()[`E2E_USER_${letter}_EMAIL`];
  if (!email) throw new RigError(`E2E_USER_${letter}_EMAIL is not in the env file`);
  if (!new RegExp(`^e2e-player${letter}(\\+clerk_test)?@chessbattle\\.dev$`, "i").test(email)) {
    throw new RigError(`refusing: E2E_USER_${letter}_EMAIL is not a registered E2E address`);
  }
  return email;
}
