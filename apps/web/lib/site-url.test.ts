// appOrigin() (phase-09 plan §12.1 `WEB/lib/site-url.test.ts`): NEXT_PUBLIC_SITE_URL wins, only its origin is used, and
// anything unusable falls back to the canonical BASE_URL.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BASE_URL } from "@/lib/seo";
import { appOrigin, appUrl } from "./site-url";

const DEV = "https://replay-chess-dev-replaychess007-1069.vercel.app";

describe("appOrigin", () => {
  it("prefers NEXT_PUBLIC_SITE_URL", () => {
    assert.equal(appOrigin(DEV), DEV);
    assert.equal(appOrigin("https://playchess.tech"), "https://playchess.tech");
    assert.equal(appOrigin("http://localhost:3900"), "http://localhost:3900");
  });

  it("keeps only the origin (trailing slash, path, query and whitespace dropped)", () => {
    assert.equal(appOrigin(`${DEV}/`), DEV);
    assert.equal(appOrigin(`  ${DEV}/play?x=1  `), DEV);
  });

  it("falls back to BASE_URL when blank, not a URL or not http(s)", () => {
    for (const v of ["", "   ", "replay-chess-dev.vercel.app", "javascript:alert(1)", "ftp://example.com"]) {
      assert.equal(appOrigin(v), BASE_URL, String(v));
    }
  });

  it("reads process.env.NEXT_PUBLIC_SITE_URL by default, and BASE_URL when it is unset", () => {
    const saved = process.env.NEXT_PUBLIC_SITE_URL;
    try {
      process.env.NEXT_PUBLIC_SITE_URL = DEV;
      assert.equal(appOrigin(), DEV);
      delete process.env.NEXT_PUBLIC_SITE_URL;
      assert.equal(appOrigin(), BASE_URL);
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = saved;
    }
  });

  it("appUrl joins the origin and an app path with exactly one slash", () => {
    assert.equal(appUrl("/join/ABCD2345", `${DEV}/`), `${DEV}/join/ABCD2345`);
    assert.equal(appUrl("s/7KD0CBPZ", DEV), `${DEV}/s/7KD0CBPZ`);
    assert.equal(appUrl("/join/ABCD2345", ""), `${BASE_URL}/join/ABCD2345`);
  });
});
