// The maintenance notice on the server (phase-11 plan §7.3 A6, D10; owner WP-F): the one read every server consumer
// uses (GET /api/system/notice, the route-wrapper gate in lib/api/maintenance.ts, the middleware document gate). The
// value comes from getOps() (Edge Config store `replay-ops` key `notice`, adaptive memo 300/120/60 s, env fallback
// `MAINTENANCE_MODE`, `OPS_OVERRIDE` in test builds only), so a request costs no Edge Config read inside a memo window
// and never a database statement.
//
// `getNotice()` answers what clients may see: `null` when there is none, it is invalid (getOps() already dropped it), or
// it was `resolved` more than 10 minutes after its end. `getActiveNotice()` answers what gates act on: only `active`.
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { getOps, type Ops } from "./ops";
import { liveNotice } from "./notice";

export type NoticeDeps = { ops: () => Promise<Pick<Ops, "notice">>; now: () => number };

const defaultDeps: NoticeDeps = { ops: getOps, now: () => Date.now() };

/** The notice clients see (A6), or null. Never throws: a failed read is no notice. */
export async function getNotice(deps: NoticeDeps = defaultDeps): Promise<SystemNoticeV1 | null> {
  try {
    const { notice } = await deps.ops();
    return liveNotice(notice, deps.now());
  } catch {
    return null;
  }
}

/** The notice the gates act on: only an `active` one. */
export async function getActiveNotice(deps: NoticeDeps = defaultDeps): Promise<SystemNoticeV1 | null> {
  const notice = await getNotice(deps);
  return notice?.mode === "active" ? notice : null;
}
