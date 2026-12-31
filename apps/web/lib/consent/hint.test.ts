// The consent bar's pre-paint room (lib/consent/hint.ts; verify-2 UI M3).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONSENT_EST_ATTR, CONSENT_HINT_SCRIPT, CONSENT_VALUE_RE } from "./hint";
import { parseConsent } from "./cookie";

function run(cookie: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const document = { cookie, documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
  new Function("document", CONSENT_HINT_SCRIPT)(document);
  return attrs;
}

describe("consent hint script", () => {
  it("a signed-out first visit: the bar's room is reserved before paint", () => {
    assert.deepEqual(run(""), { "data-rc-consent": "bar", [CONSENT_EST_ATTR]: "" });
    assert.deepEqual(run("__client_uat=0; rc_consent=garbage"), { "data-rc-consent": "bar", [CONSENT_EST_ATTR]: "" });
  });

  it("a valid choice, or a signed-in visitor: nothing", () => {
    assert.deepEqual(run("rc_consent=v1:0:0:0:1795000000:anonAnonAnonAn01"), {});
    assert.deepEqual(run("rc_consent=v1%3A1%3A1%3A0%3A1795000000%3AanonAnonAnonAn01"), {});
    assert.deepEqual(run("__client_uat=1795000000"), {});
    assert.deepEqual(run("__client_uat_ab12cd=1795000000"), {});
  });

  it("the script's rule is parseConsent's", () => {
    for (const v of ["v1:0:0:0:1795000000:anonAnonAnonAn01", "v1:1:1:1:1:AbCdEfGhIjKlMnOp", "v1:2:0:0:1:AbCdEfGhIjKlMnOp", "v2:0:0:0:1:AbCdEfGhIjKlMnOp", "v1:0:0:0:1:short"]) {
      assert.equal(CONSENT_VALUE_RE.test(v), parseConsent(v) !== null, v);
    }
  });
});
