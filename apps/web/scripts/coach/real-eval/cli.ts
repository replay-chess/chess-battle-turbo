// Round 9: the real-game eval without a model key (the mock provider): `bin/r9-run.sh scripts/coach/real-eval/cli.ts
// [--only 1,2] [--json file]`. The live run goes through bin/r9-live.sh (live-check.ts --real).
import { runRealEval } from "./run";

void runRealEval(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "<db-url>") : "failed");
  process.exitCode = 1;
});
