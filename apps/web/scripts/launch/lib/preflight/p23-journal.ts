// P23 · Journal compatibility (plan §8.1 P23; feasibility §9; interface check N28). Local: the socket's
// journal-compat integration test exists (P13-F creates apps/web-socket/test/journal-compat.int.test.ts with its
// fixtures). Its run for the launch tag against the R#1 tag's journals, both directions, is the owner's evidence: tick.
import { existsSync } from "node:fs";
import path from "node:path";
import { tickParts } from "./context";
import { defineCheck, fail, pass, result } from "./types";

export const JOURNAL_COMPAT_TEST = "apps/web-socket/test/journal-compat.int.test.ts";
const TICKS = [{ id: "P23.journal-compat-r1", what: "journal-compat.int.test.ts is green for the launch tag against the R#1 tag's journals, both directions" }] as const;

export default defineCheck({
  id: "P23",
  title: "Journal compatibility test present; green for the launch tag against R#1's journals",
  kind: "local",
  ticks: TICKS,
  async run(ctx) {
    const here = existsSync(path.join(ctx.root, JOURNAL_COMPAT_TEST));
    return result([here ? pass("test", JOURNAL_COMPAT_TEST) : fail("test", `${JOURNAL_COMPAT_TEST} is missing (P13-F)`), ...tickParts(ctx, TICKS)]);
  },
});
