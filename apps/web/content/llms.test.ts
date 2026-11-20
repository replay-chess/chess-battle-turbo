// /llms.txt (FIX-1, verify-1 plan M6): the switch-off text is today's file; the v3 text carries the catalogue prices.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createHash } from "node:crypto";
import { priceLabel } from "@/lib/billing/activation-copy";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { LLMS_LEGACY, LLMS_V3 } from "./llms";

describe("/llms.txt text", () => {
  it("switch off: byte for byte the public/llms.txt it replaced (sha-256 of that file at b5ad278)", () => {
    assert.equal(createHash("sha256").update(LLMS_LEGACY).digest("hex"), "8cc0eff7b37341b47588c9927a26115b4a4ba0cfdb2f1ee57610bd39f0f6f053");
  });

  it("switch on: coaching positioning, catalogue prices and trial, no API docs, no vendor or model names", () => {
    assert.match(LLMS_V3, /^# ReplayChess\n/);
    assert.ok(LLMS_V3.includes(`${priceLabel("month").price} a month or ${priceLabel("year").price} a year, with a ${TRIAL_DAYS}-day free trial`));
    assert.ok(!LLMS_V3.includes("/docs/api"), "the API docs page is gone in v3");
    assert.ok(!/replay iconic positions/i.test(LLMS_V3));
    assert.ok(!/\b(Dodo|Polar|OpenRouter|Anthropic|Claude|OpenAI|GPT)\b/.test(LLMS_V3));
    for (const line of LLMS_V3.split("\n").filter((l) => l.startsWith("- ["))) assert.match(line, /\]\(https:\/\/www\.playchess\.tech\/[a-z-]*\)/, line);
  });

  it("the route file replaced the public file (a public file and a route cannot share a path)", () => {
    assert.throws(() => readFileSync(new URL("../public/llms.txt", import.meta.url)));
  });
});
