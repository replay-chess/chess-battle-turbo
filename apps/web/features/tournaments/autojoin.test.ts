// `autojoin=1` honoured only when this tab's own gated CTA armed it (verify-2 security 5; ./autojoin.ts).
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { armAutojoin, AUTOJOIN_TTL_MS, autojoinSlugOf, takeAutojoin } from "./autojoin";

class MemoryStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const g = globalThis as unknown as { window?: { sessionStorage: MemoryStorage } };

describe("autojoin marker", () => {
  beforeEach(() => {
    g.window = { sessionStorage: new MemoryStorage() };
  });

  it("reads the slug from the gated CTAs' return URLs (plain and encoded inside redirect_url)", () => {
    assert.equal(autojoinSlugOf("/t/friday-opera-arena-txc/join?autojoin=1"), "friday-opera-arena-txc");
    assert.equal(autojoinSlugOf("/t/friday-opera-arena-txc/join?c=V8MY9HCV&i=zugs8j.Y2QCHW&autojoin=1"), "friday-opera-arena-txc");
    assert.equal(
      autojoinSlugOf(`/sign-in?redirect_url=${encodeURIComponent("/t/sunday-fischer-cup-4yp/join?autojoin=1")}`),
      "sunday-fischer-cup-4yp",
    );
    assert.equal(
      autojoinSlugOf(`/pricing?reason=ended&redirect_url=${encodeURIComponent("/t/tal-attack-night-bgp/join?c=44DNGAC0&autojoin=1")}`),
      "tal-attack-night-bgp",
    );
    assert.equal(autojoinSlugOf("/t/friday-opera-arena-txc/join"), null, "no autojoin, no marker");
    assert.equal(autojoinSlugOf("/tournaments?tab=live"), null);
  });

  it("a bare outside link finds no marker: no join", () => {
    assert.equal(takeAutojoin("friday-opera-arena-txc"), false);
  });

  it("an armed slug joins once, within the TTL, for that slug only", () => {
    const t0 = 1_800_000_000_000;
    armAutojoin("friday-opera-arena-txc", t0);
    assert.equal(takeAutojoin("sunday-fischer-cup-4yp", t0 + 1_000), false, "another arena's page");
    assert.equal(takeAutojoin("friday-opera-arena-txc", t0 + 1_000), false, "the wrong-slug read consumed the marker");
    armAutojoin("friday-opera-arena-txc", t0);
    assert.equal(takeAutojoin("friday-opera-arena-txc", t0 + AUTOJOIN_TTL_MS), true);
    assert.equal(takeAutojoin("friday-opera-arena-txc", t0 + AUTOJOIN_TTL_MS), false, "once");
    armAutojoin("friday-opera-arena-txc", t0);
    assert.equal(takeAutojoin("friday-opera-arena-txc", t0 + AUTOJOIN_TTL_MS + 1), false, "expired");
  });

  it("blocked storage: never joins, never throws", () => {
    g.window = {
      get sessionStorage(): MemoryStorage {
        throw new Error("SecurityError");
      },
    } as unknown as { sessionStorage: MemoryStorage };
    armAutojoin("friday-opera-arena-txc");
    assert.equal(takeAutojoin("friday-opera-arena-txc"), false);
  });
});
