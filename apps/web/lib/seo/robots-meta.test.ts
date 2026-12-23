// fix-r14b item 6 (staging ba5b27d0: the landing page's robots meta said "index, follow" on dev while the X-Robots-Tag
// header and robots.txt said noindex / disallow): the meta follows the header's rule on every build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { noindexFor } from "@/lib/auth/route-classes/rules";
import { robotsMetadata } from "./site-metadata";

test("robots meta: noindex, nofollow on every build but production, exactly as the X-Robots-Tag header", () => {
  const cases: Record<string, string | undefined>[] = [
    { NEXT_PUBLIC_APP_ENV: "dev" },
    { NEXT_PUBLIC_APP_ENV: "test" },
    { NEXT_PUBLIC_APP_ENV: "preview" },
    { NEXT_PUBLIC_APP_ENV: "production" },
    { NEXT_PUBLIC_APP_ENV: undefined, VERCEL_ENV: "preview" },
    { NEXT_PUBLIC_APP_ENV: undefined, VERCEL_ENV: "production" },
    {},
  ];
  for (const env of cases) {
    const meta = robotsMetadata(env);
    const indexable = !noindexFor(env);
    assert.deepEqual(meta, { index: indexable, follow: indexable }, JSON.stringify(env));
  }
  assert.deepEqual(robotsMetadata({ NEXT_PUBLIC_APP_ENV: "dev" }), { index: false, follow: false });
  assert.deepEqual(robotsMetadata({ NEXT_PUBLIC_APP_ENV: "production" }), { index: true, follow: true });
});
