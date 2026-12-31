// Coach fault injection for tests (phase-07 plan D22, §11.4, §12.2): the `x-rc-fault` coach modes on CO-3 / CO-4.
//
// Read only when P1's single guard passes: testHooksEnabled() (APP_ENV dev|test AND ALLOW_TEST_HOOKS=1) AND the
// request's `x-e2e-token` equals E2E_TEST_TOKEN (timing-safe, as x-rc-now). In production both headers are ignored.
// route() handles its own HTTP fault statuses (401, 402, 429, 500, 503) first; the coach modes below never collide.
//
//   llm mode    the mock provider's scripted fault (lib/coach/llm/mock.ts): normal, unverified_once,
//               unverified_twice, slow, tool_round, refusal, llm_down, timeout, max_tokens, injection_echo
//   engine_down the engine client answers `unavailable` without calling the worker (the what-if pre-run then falls
//               back to `engine_unavailable`, tools answer the engine-down error)
//   x-rc-fault-at  `unverified_twice`: the index of the failing sentence on the second draft (0 → fallback, ≥ 2 →
//               truncated), default 0; `unverified_once`: the index of the failing sentence on the first draft (≥ 1:
//               the earlier sentences stream, then the retract)
import { E2E_TOKEN_HEADER } from "@/lib/api/now";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";
import { isMockFault, type MockFault } from "./llm/types";

export const COACH_FAULT_HEADER = "x-rc-fault";
export const COACH_FAULT_AT_HEADER = "x-rc-fault-at";

/** Every coach mode the header accepts (the mock's faults plus `engine_down`). */
export const COACH_FAULT_MODES = ["normal", "unverified_once", "unverified_twice", "slow", "tool_round", "refusal", "llm_down", "timeout", "max_tokens", "injection_echo", "engine_down"] as const;
export type CoachFaultMode = (typeof COACH_FAULT_MODES)[number];

export type CoachFaults = {
  /** The mock provider's mode (undefined: the script's normal answer). */
  llm?: MockFault;
  engineDown: boolean;
  unverifiedAt?: number;
};

export const NO_FAULTS: CoachFaults = { engineDown: false };

type Env = Readonly<Record<string, string | undefined>>;
type HeaderBag = Pick<Headers, "get">;

/** The request's coach faults, or none when the guard does not pass. */
export function coachFaults(headers: HeaderBag, env: Env = process.env): CoachFaults {
  if (!testHooksEnabled(env)) return NO_FAULTS;
  if (!tokenMatchesSecret(headers.get(E2E_TOKEN_HEADER), env.E2E_TEST_TOKEN)) return NO_FAULTS;
  const raw = headers.get(COACH_FAULT_HEADER)?.trim() ?? "";
  const atRaw = headers.get(COACH_FAULT_AT_HEADER)?.trim();
  const at = atRaw && /^\d{1,2}$/.test(atRaw) ? Number(atRaw) : NaN;
  const unverifiedAt = Number.isInteger(at) && at >= 0 && at <= 12 ? at : undefined;
  if (raw === "engine_down") return { engineDown: true, ...(unverifiedAt !== undefined ? { unverifiedAt } : {}) };
  if (isMockFault(raw)) return { llm: raw, engineDown: false, ...(unverifiedAt !== undefined ? { unverifiedAt } : {}) };
  return NO_FAULTS;
}
