/**
 * A launch annotation on the PostHog production project (phase-13 plan §10.1: "Launch freeze", "Launch opened",
 * "Rollback R1", … on every chart; verify-1 plan-completeness F10). "Launch opened" is written by open.ts; this writes
 * the others at the runbook's steps (window step 1 "Launch freeze"; rollback.md "Rollback R<n>").
 *
 *   pnpm --filter web launch:annotate --text "Launch freeze"            # dry run: prints the request (no key)
 *   pnpm --filter web launch:annotate --text "Launch freeze" --apply    # posts it
 *
 * The text is one of lib/launch-copy.ts ANNOTATIONS (no free text: an annotation is visible to the whole project). The
 * host rules are open.ts's: POSTHOG_API_HOST https on the PostHog cloud hosts, or loopback (the local sink); key
 * POSTHOG_PERSONAL_API_KEY (never printed), project POSTHOG_PROJECT_ID. Exit 0 ok, 1 the post failed, 2 usage.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANNOTATIONS, type LaunchAnnotation } from "./lib/launch-copy";
import { selectedVariantId } from "./lib/variant";
import { annotationRequest } from "./open";

export function parseAnnotateArgs(argv: readonly string[]): { text: LaunchAnnotation; apply: boolean } {
  let text: string | undefined;
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--apply") apply = true;
    else if (a === "--text") text = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!text || !(ANNOTATIONS as readonly string[]).includes(text)) throw new Error(`--text must be one of: ${ANNOTATIONS.join(", ")}`);
  return { text: text as LaunchAnnotation, apply };
}

export async function main(
  argv: readonly string[],
  deps: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; now?: () => Date; out?: (l: string) => void; variant?: string } = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const out = deps.out ?? ((l: string) => console.log(l));
  let o;
  try {
    o = parseAnnotateArgs(argv);
  } catch (e) {
    out(`annotate: ${(e as Error).message}`);
    return 2;
  }
  let req;
  try {
    req = annotationRequest(env, (deps.now ?? (() => new Date()))(), deps.variant ?? selectedVariantId(), o.text);
  } catch (e) {
    out(`annotate: refused: ${(e as Error).message}`);
    return 2;
  }
  out(`annotate: ${o.apply ? "APPLY" : "dry run"} POST ${new URL(req.url).host}${new URL(req.url).pathname} ${req.body}`);
  if (!o.apply) return 0;
  if (!env.POSTHOG_PERSONAL_API_KEY || !env.POSTHOG_PROJECT_ID) {
    out("annotate: needs POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID");
    return 2;
  }
  const res = await (deps.fetchImpl ?? fetch)(req.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env.POSTHOG_PERSONAL_API_KEY}` },
    body: req.body,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res?.ok) {
    out(`annotate: the post failed (${res ? res.status : "network"})`);
    return 1;
  }
  out("annotate: posted");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
