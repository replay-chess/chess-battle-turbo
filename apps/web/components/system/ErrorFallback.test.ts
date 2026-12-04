// fix-r3 (staging 2026-12-04 N3: the shell with an EMPTY main area): every error boundary that loads its body lazily
// (`next/dynamic`) has a first frame — ErrorFallback, the heading and a working Reload — so a boundary drawn in the
// browser (Next's bare error document after a server failure, or a client error) never renders nothing while the body
// chunk loads or when its request is lost.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BOUNDARIES = ["app/_p11/app-error.p11-on.tsx", "app/_p11/root-error.p11-on.tsx", "app/_p11/marketing-error.p11-on.tsx"];

describe("error boundaries never render nothing", () => {
  for (const file of BOUNDARIES) {
    it(`${file}: the lazy 500 body has ErrorFallback as its loading frame`, () => {
      const src = readFileSync(path.join(WEB, file), "utf8");
      const lazies = [...src.matchAll(/dynamic\(\(\) => import\("@\/components\/system\/ErrorBody"\)[^;]*;/g)].map((m) => m[0]);
      assert.ok(lazies.length >= 1, "the boundary loads ErrorBody lazily");
      for (const call of lazies) assert.match(call, /loading: \(\) => <ErrorFallback \/>/);
    });
  }

  it("ErrorFallback says what happened and offers a working Reload", () => {
    const src = readFileSync(path.join(WEB, "components/system/ErrorFallback.tsx"), "utf8");
    assert.match(src, /data-testid="error-fallback"/);
    assert.match(src, />Something Went Wrong</);
    assert.match(src, /onClick=\{\(\) => window\.location\.reload\(\)\}/);
  });
});
