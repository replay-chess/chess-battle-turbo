// P20 · Public repository hygiene (plan §8.1 P20, §11.2; feasibility SEC-1, SEC-2). Local:
//   - REPO/CLAUDE.md holds no IP address, e-mail address, Neon project or branch id, dev URL (*.vercel.app, sslip.io)
//     or registrar name (they belong in the gitignored CLAUDE.local.md; OD-13). Matches are counted per kind, never
//     printed;
//   - the runbooks (docs/runbooks/*.md) hold no e-mail address and no registrar name either (verify-1 security F6).
//     Operator details they need (server IPs that DNS publishes anyway, `deploy@<ip>` ssh targets, VCN addresses,
//     example.test addresses) are allowed;
//   - gitleaks over the WHOLE history (`gitleaks git --log-opts=--all --redact`, the repo's .gitleaks.toml and the
//     committed .gitleaks-baseline.json, as ci.yml runs it) finds nothing new. A finding means "rotate first".
// Owner ticks: the baseline's historical credentials (k8s/secrets.yaml: two Clerk development keys and a database URL)
// are rotated, and replay-chess uses a fresh sk_live_ key distinct from the old project's (§11.2 item 3).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

const TICKS = [
  { id: "P20.baseline-rotated", what: "every credential recorded in .gitleaks-baseline.json (k8s/secrets.yaml history) is rotated or revoked, the sk_test_ key included" },
  { id: "P20.fresh-sk-live", what: "replay-chess uses a fresh sk_live_ key created at T-7 d, distinct from the old Vercel project's key" },
] as const;

export const CLAUDE_MD_PATTERNS: readonly { kind: string; re: RegExp }[] = [
  { kind: "IP address", re: /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g },
  { kind: "e-mail address", re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g },
  { kind: "Neon branch id", re: /\bbr-[a-z]+-[a-z]+-[a-z0-9]{8}\b/g },
  { kind: "Neon project id", re: /\b[a-z]+-[a-z]+-\d{8}\b/g },
  { kind: "dev URL", re: /\b[\w-]+\.vercel\.app\b|\bsslip\.io\b/g },
  { kind: "registrar", re: /\bHostinger\b/gi },
];

/** The runbooks' stricter half: e-mail addresses (not `user@<ip>` ssh targets or example domains) and registrar names. */
export const RUNBOOK_PATTERNS: readonly { kind: string; re: RegExp }[] = [
  { kind: "e-mail address", re: /\b[\w.+-]+@(?!\d{1,3}(?:\.\d{1,3}){3}\b)(?!example\.(?:test|com|org)\b)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi },
  { kind: "registrar", re: /\bHostinger\b/gi },
];

export function runbookFindings(text: string): string[] {
  return RUNBOOK_PATTERNS.flatMap(({ kind, re }) => {
    const n = (text.match(re) ?? []).length;
    return n ? [`${n} × ${kind}`] : [];
  });
}

export function claudeMdFindings(text: string): string[] {
  return CLAUDE_MD_PATTERNS.flatMap(({ kind, re }) => {
    const n = (text.match(re) ?? []).length;
    return n ? [`${n} × ${kind}`] : [];
  });
}

interface GitleaksFinding {
  RuleID?: string;
  Commit?: string;
  File?: string;
}

export function gitleaksPart(ctx: Pick<PreflightContext, "exec" | "root">): Part {
  const dir = mkdtempSync(path.join(tmpdir(), "rc-preflight-gitleaks-"));
  const report = path.join(dir, "report.json");
  try {
    const args = ["git", ctx.root, "--log-opts=--all", "--redact", "--no-banner", "--report-format", "json", "--report-path", report, "--exit-code", "0"];
    if (existsSync(path.join(ctx.root, ".gitleaks.toml"))) args.push("--config", path.join(ctx.root, ".gitleaks.toml"));
    if (existsSync(path.join(ctx.root, ".gitleaks-baseline.json"))) args.push("--baseline-path", path.join(ctx.root, ".gitleaks-baseline.json"));
    const r = ctx.exec("gitleaks", args, { cwd: ctx.root, timeoutMs: 600_000 });
    if (r.status !== 0 || !existsSync(report)) return owner("gitleaks", `gitleaks could not run (exit ${r.status}; install gitleaks 8.30.1)`);
    const found = JSON.parse(readFileSync(report, "utf8") || "[]") as GitleaksFinding[];
    if (found.length === 0) return pass("gitleaks", "whole history: nothing beyond the reviewed baseline");
    const shown = found.slice(0, 5).map((f) => `${f.RuleID ?? "?"} in ${f.File ?? "?"}@${(f.Commit ?? "").slice(0, 8)}`);
    return fail("gitleaks", `${found.length} finding(s) beyond the baseline (rotate first, then continue): ${shown.join("; ")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default defineCheck({
  id: "P20",
  title: "Public repo hygiene: CLAUDE.md clean, gitleaks over the whole history, leaked keys rotated",
  kind: "local",
  ticks: TICKS,
  async run(ctx) {
    const parts: Part[] = [];
    const file = path.join(ctx.root, "CLAUDE.md");
    const hits = existsSync(file) ? claudeMdFindings(readFileSync(file, "utf8")) : [];
    parts.push(hits.length ? fail("CLAUDE.md", `move to the gitignored CLAUDE.local.md (OD-13): ${hits.join(", ")}`) : pass("CLAUDE.md", "no IP, e-mail, Neon id, dev URL or registrar"));
    const dir = path.join(ctx.root, "docs", "runbooks");
    const runbooks = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")) : [];
    const dirty = runbooks.flatMap((f) => {
      const h = runbookFindings(readFileSync(path.join(dir, f), "utf8"));
      return h.length ? [`${f}: ${h.join(", ")}`] : [];
    });
    parts.push(dirty.length ? fail("runbooks", `move to CLAUDE.local.md: ${dirty.join("; ")}`) : pass("runbooks", `${runbooks.length} runbooks: no e-mail address or registrar`));
    parts.push(gitleaksPart(ctx));
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
