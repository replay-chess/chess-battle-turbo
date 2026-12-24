import type { Scenario } from "../writer";
import { empty, lapsed, newUser, nonMember, paused, paymentFailed, paymentProblem, signedOut, storeMemberAndroid, storeMemberIos, trial, trialEnded } from "./account-states";
import { errors, errorsByStatus, maintenance, maintenanceSoon, updateAvailable, updateRequired } from "./failures";
import { heavyUser } from "./heavy-user";
import { memberDefault } from "./member-default";
import { screenshots } from "./screenshots";

/** Short names the launch arguments and docs/native/store/screenshots.md use. */
export const ALIASES: Record<string, string> = { member: "member-default", nonmember: "non-member", onboarding: "new-user", signedout: "signed-out" };

export function buildAll(): Scenario[] {
  const all = [memberDefault(), screenshots(), empty(), newUser(), nonMember(), trial(), trialEnded(), lapsed(), paused(), paymentProblem(), paymentFailed(), storeMemberIos(), storeMemberAndroid(), signedOut(), heavyUser(), errors(), ...errorsByStatus(), maintenance(), maintenanceSoon(), updateRequired(), updateAvailable()];
  const problems = all.flatMap((s) => s.problems);
  // One line per endpoint is enough to fix them.
  const first = new Map(problems.map((p): [string, string] => [p.split(" ").slice(0, 2).join(" "), p]));
  if (problems.length) throw new Error(`${problems.length} answers do not match @repo/contracts:\n${[...first.values()].join("\n")}`);
  return all;
}
