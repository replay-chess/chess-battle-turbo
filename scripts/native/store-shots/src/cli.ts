// Entry of ./store-shots. Exit codes: 0 done, 1 a check failed, 2 wrong use.
import path from "node:path";
import { build } from "./build";
import { checkFinished, checkRaws, type Finding } from "./check";
import { Renderer } from "./render";
import { sheet } from "./sheet";
import { DEVICES, rawNames, shotsOf, type PlatformId } from "./spec";
import { makeStandins } from "./standins";

const USAGE = `store-shots build    --platform ios|android --in <raw shots> --out <folder> [--device <id>] [--allow-standins]
store-shots check    --platform ios|android [--in <raw shots>] [--out <finished>] [--allow-standins]
store-shots sheet    --out <file.png> [--ios <finished>] [--android <finished>]
store-shots standins --platform ios|android --out <folder>     stand-ins for the raw shots, for design work only
store-shots list     --platform ios|android [--device <id>]    the raw files that build expects: file, size, appearance, route
store-shots test`;

const [cmd, ...rest] = process.argv.slice(2);
const KNOWN = new Set(["platform", "in", "out", "device", "allow-standins", "ios", "android"]);
const flags = new Map<string, string>();
for (let i = 0; i < rest.length; i++) {
  const a = rest[i]!;
  if (!a.startsWith("--") || !KNOWN.has(a.slice(2))) stop(`unexpected ${a}`);
  const next = rest[i + 1];
  if (next === undefined || next.startsWith("--")) flags.set(a.slice(2), "yes");
  else { flags.set(a.slice(2), next); i++; }
}
function stop(why: string): never {
  console.error(`store-shots: ${why}\n\n${USAGE}`);
  process.exit(2);
}
const need = (n: string): string => flags.get(n) ?? stop(`--${n} is missing`);
const folder = (n: string): string => path.resolve(need(n));
const platform = (): PlatformId => { const p = need("platform"); return p === "ios" || p === "android" ? p : stop(`--platform is ios or android, not ${p}`); };
const standinsOk = flags.has("allow-standins");

/** Prints what was found; true when nothing failed. */
function report(title: string, found: Finding[]): boolean {
  const fails = found.filter((f) => f.level === "fail");
  const looks = found.filter((f) => f.level === "look");
  for (const f of fails) console.log(`FAIL  ${f.where}: ${f.what}`);
  for (const f of looks) console.log(`look  ${f.where}: ${f.what}`);
  console.log(`${title}: ${fails.length ? `${fails.length} failed` : "passed"}${looks.length ? `, ${looks.length} to look at` : ""}`);
  return fails.length === 0;
}

async function withRenderer<T>(f: (r: Renderer) => Promise<T>): Promise<T> {
  const r = await Renderer.open();
  try { return await f(r); } finally { await r.close(); }
}

let ok = true;
switch (cmd) {
  case "build": {
    const p = platform();
    const [input, out, device] = [folder("in"), folder("out"), flags.get("device")];
    if (device && device !== "feature" && !DEVICES[p].some((d) => d.id === device)) stop(`no device ${device}: ${DEVICES[p].map((d) => d.id).join(", ")}`);
    if (device !== "feature" && !report("raw shots", await checkRaws(p, input, standinsOk, device))) { ok = false; console.log("Nothing was built."); break; }
    await withRenderer(async (r) => {
      const m = await build(p, input, out, r, device);
      console.log(`${m.entries.length} pictures in ${out}`);
      if (!device) {
        ok = report("finished pictures", await checkFinished(p, out, input, standinsOk));
        await sheet({ [p]: out }, path.join(out, "contact-sheet.png"), r);
      }
    });
    if (device) console.log("Only a part was built: build.json is unchanged. Build all before you check or upload.");
    break;
  }
  case "check": {
    const p = platform();
    const [input, out] = [flags.get("in"), flags.get("out")];
    if (!input && !out) stop("give --in, --out or both");
    if (input) ok = report("raw shots", await checkRaws(p, path.resolve(input), standinsOk));
    if (out) ok = report("finished pictures", await checkFinished(p, path.resolve(out), input ? path.resolve(input) : null, standinsOk)) && ok;
    break;
  }
  case "sheet": {
    const [ios, android] = [flags.get("ios"), flags.get("android")];
    if (!ios && !android) stop("give --ios, --android or both");
    await withRenderer((r) => sheet({ ...(ios && { ios: path.resolve(ios) }), ...(android && { android: path.resolve(android) }) }, folder("out"), r));
    break;
  }
  case "standins":
    console.log(`${await withRenderer((r) => makeStandins(platform(), folder("out"), r))} stand-ins in ${folder("out")}`);
    break;
  case "list": {
    const p = platform();
    const only = flags.get("device");
    for (const d of DEVICES[p]) for (const s of shotsOf(d)) if (!only || only === d.id) console.log([`${d.id}/${rawNames(s)[0]}`, `${d.width}x${d.height}`, s.screen, s.route].join("\t"));
    break;
  }
  default:
    stop(cmd ? `unknown command ${cmd}` : "no command");
}
process.exit(ok ? 0 : 1);
