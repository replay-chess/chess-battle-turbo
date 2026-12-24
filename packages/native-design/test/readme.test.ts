import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "../src/icons";
import { buildOutputs } from "../src/outputs";
import { ANDROID, IOS, REPO } from "../src/paths";

/** The design modules of both apps also have code that is written by hand. */
const byHand = (dir: string, ext: string) =>
  readdirSync(path.join(REPO, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(ext) && !/generated\//i.test(f))
    .map((f) => readFileSync(path.join(REPO, dir, f), "utf8"));

test("the handbook names only things that exist", () => {
  const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
  const all = (dir: string, ext: string) => [...[...buildOutputs().outputs].filter(([f]) => f.endsWith(ext)).map(([, text]) => String(text)), ...byHand(dir, ext)].join("\n");
  const code = { RC: all(IOS, ".swift"), Rc: all(ANDROID, ".kt") };
  const names = [...readme.matchAll(/\b(RC|Rc)([A-Z]\w+)(?:\.(\w+))?/g)];
  assert.ok(names.length > 60);
  for (const [whole, prefix, type, member] of names) {
    const text = code[prefix as "RC" | "Rc"];
    if (whole === "RCDesign") continue; // the module
    assert.match(text, new RegExp(`\\b(enum|struct|object|class|val|fun|interface) ${prefix}${type}\\b`), whole);
    if (member) assert.match(text, new RegExp(`\\b(let|func|fun|val|var|case|enum|struct) ${member}\\b|^ {4}${member}\\(`, "m"), whole);
  }
});
