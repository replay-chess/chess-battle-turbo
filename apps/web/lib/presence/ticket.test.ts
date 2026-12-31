import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRESENCE_TICKET_MAX_CHARS as CT_MAX, PRESENCE_TICKET_TTL_SEC as CT_TTL, PresenceTicketClaims } from "@repo/contracts/socket/presence";
import { Ref } from "@repo/contracts/http/common";
import { mintSocketToken, parseSocketKeyRing, verifySocketToken } from "@repo/contracts/socket/token";
import { PRESENCE_TICKET_MAX_CHARS, PRESENCE_TICKET_TTL_SEC, presenceTicketNeedsRefresh, signPresenceTicket, verifyPresenceTicket } from "./ticket";

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");
const ring = parseSocketKeyRing(`k2:${key(2)}`);
const now = new Date("2026-12-02T10:00:00Z");
const sign = (r = ring, over: Partial<{ watcher: string; target: string; ttlSec: number; now: Date }> = {}) =>
  signPresenceTicket({ watcher: "cviewer00000000000000000a", target: "ctarget00000000000000000a", now, ...over }, r);

describe("presence ticket (D8, §7.4)", () => {
  it("sign/verify round trip; the claims parse with the contract's schema", () => {
    const t = sign();
    assert.ok(t.length <= PRESENCE_TICKET_MAX_CHARS);
    const v = verifyPresenceTicket(t, ring, { watcher: "cviewer00000000000000000a", target: "ctarget00000000000000000a", now });
    assert.equal(v.ok, true);
    if (!v.ok) return;
    assert.deepEqual(v.claims, { v: 1, typ: "presence", kid: "k2", w: "cviewer00000000000000000a", t: "ctarget00000000000000000a", exp: now.getTime() / 1000 + 600 });
    assert.deepEqual(PresenceTicketClaims.parse(v.claims), { typ: "presence", w: "cviewer00000000000000000a", t: "ctarget00000000000000000a", exp: now.getTime() / 1000 + 600 });
  });

  it("the constants agree with the contract", () => {
    assert.equal(PRESENCE_TICKET_TTL_SEC, CT_TTL);
    assert.equal(PRESENCE_TICKET_MAX_CHARS, CT_MAX);
  });

  it("signs exactly the refs the contract's Ref accepts", () => {
    for (const ref of ["ctarget00000000000000000a", "c" + "a".repeat(20), "c" + "a".repeat(31), "c" + "a".repeat(19), "c" + "a".repeat(32), "Ctarget00000000000000000a", "u_target", "ctarget0000000000000000-a"]) {
      const contractOk = Ref.safeParse(ref).success;
      const signs = (() => {
        try {
          sign(ring, { target: ref });
          return true;
        } catch {
          return false;
        }
      })();
      assert.equal(signs, contractOk, ref);
    }
  });

  it("a ticket presented by another socket user, or for another target, is refused", () => {
    const t = sign();
    assert.deepEqual(verifyPresenceTicket(t, ring, { watcher: "cother000000000000000000a", now }), { ok: false, reason: "wrong_watcher" });
    assert.deepEqual(verifyPresenceTicket(t, ring, { watcher: "cviewer00000000000000000a", target: "csomeone0000000000000000a", now }), { ok: false, reason: "wrong_target" });
  });

  it("expires after ten minutes", () => {
    const t = sign();
    assert.equal(verifyPresenceTicket(t, ring, { watcher: "cviewer00000000000000000a", now: new Date(now.getTime() + 599_000) }).ok, true);
    assert.deepEqual(verifyPresenceTicket(t, ring, { watcher: "cviewer00000000000000000a", now: new Date(now.getTime() + 600_000) }), { ok: false, reason: "expired" });
  });

  it("kid rotation: a ticket signed with the old first key verifies while that kid is still listed", () => {
    const oldRing = parseSocketKeyRing(`k1:${key(1)}`);
    const rotated = parseSocketKeyRing(`k2:${key(2)},k1:${key(1)}`);
    const old = sign(oldRing);
    assert.equal(verifyPresenceTicket(old, rotated, { watcher: "cviewer00000000000000000a", now }).ok, true);
    assert.deepEqual(verifyPresenceTicket(old, ring, { watcher: "cviewer00000000000000000a", now }), { ok: false, reason: "unknown_kid" });
    const fresh = sign(rotated);
    assert.equal(verifyPresenceTicket(fresh, rotated, { watcher: "cviewer00000000000000000a", now }).ok, true);
    assert.equal(verifyPresenceTicket(fresh, ring, { watcher: "cviewer00000000000000000a", now }).ok, true);
  });

  it("tampered payloads and signatures are refused", () => {
    const t = sign();
    const [payload, sig] = t.split(".") as [string, string];
    const forgedClaims = Buffer.from(JSON.stringify({ v: 1, typ: "presence", kid: "k2", w: "cviewer00000000000000000a", t: "cprivate0000000000000000a", exp: now.getTime() / 1000 + 600 })).toString("base64url");
    assert.deepEqual(verifyPresenceTicket(`${forgedClaims}.${sig}`, ring, { watcher: "cviewer00000000000000000a", now }), { ok: false, reason: "bad_signature" });
    const flipped = sig.slice(0, 5) + (sig[5] === "A" ? "B" : "A") + sig.slice(6);
    assert.deepEqual(verifyPresenceTicket(`${payload}.${flipped}`, ring, { watcher: "cviewer00000000000000000a", now }), { ok: false, reason: "bad_signature" });
    for (const bad of [null, undefined, 42, "", "abc", "a.b.c", `${payload}.short`, "x".repeat(401)]) {
      assert.deepEqual(verifyPresenceTicket(bad, ring, { watcher: "cviewer00000000000000000a", now }), { ok: false, reason: "malformed" }, String(bad));
    }
  });

  it("a socket token is not a presence ticket, and a presence ticket is not a socket token (same key ring)", () => {
    const { token } = mintSocketToken({ sub: "cviewer00000000000000000a", env: "test", ent: 0, role: "user", name: "Viewer" }, ring, now.getTime());
    // Validly signed by the same ring, but it carries no `typ: "presence"`.
    assert.deepEqual(verifyPresenceTicket(token, ring, { watcher: "cviewer00000000000000000a", now }), { ok: false, reason: "wrong_type" });
    assert.equal(verifySocketToken(sign(), ring, now.getTime(), "test"), null);
  });

  it("refuses to sign without a key, for oneself, with bad refs or a lifetime over ten minutes", () => {
    assert.throws(() => sign(parseSocketKeyRing("")), /no signing key/);
    assert.throws(() => sign(ring, { target: "cviewer00000000000000000a" }), RangeError);
    assert.throws(() => sign(ring, { target: "bad ref" }), RangeError);
    assert.throws(() => sign(ring, { ttlSec: 601 }), RangeError);
    assert.throws(() => sign(ring, { ttlSec: 0 }), RangeError);
  });

  it("refresh when less than a minute is left (older than nine minutes)", () => {
    const exp = now.getTime() / 1000 + 600;
    assert.equal(presenceTicketNeedsRefresh({ exp }, new Date(now.getTime() + 539_000)), false);
    assert.equal(presenceTicketNeedsRefresh({ exp }, new Date(now.getTime() + 541_000)), true);
  });
});
