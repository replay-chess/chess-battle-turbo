// P1 · Env manifest vs code vs Vercel production / `launch` Preview / OCI env files (plan §8.1 P1, §7.9). One list only:
// P13-B's ops/env/manifest.ts through check-env.ts's library (no second list here). The code half (every name the code
// reads, turbo.json, the OCI examples, the root launch tooling under scripts/ops and scripts/db) runs locally; the
// deployed halves need the owner's NAMES-ONLY exports, passed as preflight inputs (values are never needed or printed).
import path from "node:path";
import { parseArgs as checkEnvArgs, run as checkEnv, type Finding } from "../../check-env";
import type { PreflightContext } from "./context";
import { defineCheck, fail, owner, pass, result, type Part } from "./types";

function summarise(findings: readonly Finding[]): string {
  const bad = findings.filter((f) => f.level === "fail");
  return bad
    .slice(0, 4)
    .map((f) => `${f.where}: ${f.message}`)
    .join("; ") + (bad.length > 4 ? `; … ${bad.length - 4} more` : "");
}

function runPart(name: string, argv: string[]): Part {
  const { findings, summary } = checkEnv(checkEnvArgs(argv));
  const bad = findings.filter((f) => f.level === "fail");
  return bad.length === 0 ? pass(name, summary.join("; ").replace(/\s+/g, " ")) : fail(name, `${bad.length} failure(s): ${summarise(findings)}`);
}

export function envParts(ctx: Pick<PreflightContext, "root" | "inputs">): Part[] {
  const root = ["--root", ctx.root];
  const parts: Part[] = [runPart("code", [...root, "--scan", "scripts/ops", "--scan", "scripts/db"])];
  const inputs: { key: "vercelNames" | "previewNames" | "socketEnv" | "workerEnv"; name: string; flag: string; argv: string[] }[] = [
    { key: "vercelNames", name: "vercel production", flag: "--vercel-names", argv: ["--environment", "production"] },
    { key: "previewNames", name: "launch preview", flag: "--vercel-names", argv: ["--environment", "preview-launch"] },
    { key: "socketEnv", name: "socket env file", flag: "--names", argv: ["--service", "socket", "--environment", "production"] },
    { key: "workerEnv", name: "worker env file", flag: "--names", argv: ["--service", "worker", "--environment", "production"] },
  ];
  for (const i of inputs) {
    const file = ctx.inputs[i.key];
    if (!file) {
      parts.push(owner(i.name, `pass a names-only export with --${i.key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} <file>`));
      continue;
    }
    parts.push(runPart(i.name, [...root, "--no-code", "--no-oci", i.flag, path.resolve(file), ...i.argv]));
  }
  return parts;
}

export default defineCheck({
  id: "P1",
  title: "Env manifest vs code vs Vercel production, launch Preview and OCI env files",
  kind: "local",
  async run(ctx) {
    return result(envParts(ctx));
  },
});
