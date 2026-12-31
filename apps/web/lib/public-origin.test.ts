// fix-r22 B: one public origin, from NEXT_PUBLIC_SITE_URL. fix-r32: production is https://www.playchess.tech; shatranj.tech
// only redirects to it and is never the fallback.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PRODUCTION_ORIGIN, publicHost, publicOrigin } from "./public-origin";

test("the deployment's NEXT_PUBLIC_SITE_URL origin, as written (no www added); the production origin without one", () => {
  assert.equal(publicOrigin("https://www.playchess.tech"), "https://www.playchess.tech");
  assert.equal(publicOrigin("https://www.playchess.tech/"), "https://www.playchess.tech");
  assert.equal(publicOrigin("https://playchess.tech"), "https://playchess.tech", "as written: no www is added");
  assert.equal(publicOrigin("https://replay-chess-dev-replaychess007-1069.vercel.app/x"), "https://replay-chess-dev-replaychess007-1069.vercel.app");
  assert.equal(publicOrigin("http://localhost:6450"), "http://localhost:6450");
  assert.equal(publicOrigin(undefined), PRODUCTION_ORIGIN);
  assert.equal(publicOrigin("not a url"), PRODUCTION_ORIGIN);
  assert.equal(publicOrigin("ftp://x"), PRODUCTION_ORIGIN);
  assert.equal(PRODUCTION_ORIGIN, "https://www.playchess.tech");
  assert.equal(publicHost("https://WWW.PlayChess.Tech"), "www.playchess.tech");
  assert.equal(publicHost(undefined), "www.playchess.tech");
  assert.ok(!publicOrigin(undefined).includes("shatranj"), "never the redirecting domain");
});
