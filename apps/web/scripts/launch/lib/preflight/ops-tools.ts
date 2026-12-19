// In-process calls of the repository's scripts/ops tools from preflight (I's sentry-alerts/uptimerobot/betterstack
// `--check`, H's dns.ts `get`): each exports `main(argv, env, io) → exit code` (0 ok, 1 drift/violation, 2 refused or
// usage — e.g. no token —, 3 API error). Preflight runs them only when live reads are on and the tool's API host is in
// LAUNCH_ALLOWED_HOSTS (the tools' own allow-lists apply on top); their output is captured, never printed in full
// (a table row may name the owner's alert address).
import { NotLiveError, assertLive, type OpsIo, type OpsMain, type PreflightContext } from "./context";
import { fail, owner, pass, type Part } from "./types";

export interface OpsRun {
  code: number;
  out: string[];
  err: string[];
}

export async function runOpsTool(ctx: PreflightContext, rel: string, argv: string[], apiHost: string): Promise<OpsRun> {
  assertLive(ctx, `https://${apiHost}/`, rel);
  const mod = await ctx.importRepo<{ main?: OpsMain }>(rel);
  if (!mod?.main) throw new NotLiveError(`${rel} is not in this tree`);
  const out: string[] = [];
  const err: string[] = [];
  const io: OpsIo = { out: (l) => out.push(l), err: (l) => err.push(l) };
  const code = await mod.main(argv, ctx.opsEnv(), io);
  return { code, out, err };
}

/** The usual exit-code reading of a `--check` run. */
export function opsPart(name: string, r: OpsRun): Part {
  const last = (r.err.at(-1) ?? r.out.at(-1) ?? "").replace(/\S+@\S+/g, "<email>").slice(0, 200);
  if (r.code === 0) return pass(name, last || "in sync");
  if (r.code === 1) return fail(name, `drift: ${last}`);
  if (r.code === 2) return owner(name, `refused (token or setting missing): ${last}`);
  return fail(name, `API error: ${last}`);
}
