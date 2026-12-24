// The App Store signature check with generated chains: one good payload, then every way a payload can be forged.
import assert from "node:assert/strict";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { extensionOids } from "../der";
import { APPLE_REAL_INTERMEDIATE, APPLE_REAL_LEAF } from "../testing/apple-public-chain";
import { signStoreJws, testCertificate, testChain, type TestChain } from "../testing/x509";
import { AppStoreJwsError, checkAppStoreChain, APPLE_INTERMEDIATE_OID, APPLE_LEAF_OID, setAppleRootForTests, verifyAppStoreJws, type JwsProblem } from "./jws";
import { APPLE_ROOT_CA_G3_PEM, APPLE_ROOT_CA_G3_SHA256 } from "./root";

const NOW = new Date("2026-12-24T12:00:00Z");
const payload = { transactionId: "1", signedDate: NOW.getTime() - 1_000 };

const refused = (jws: string, problem: JwsProblem) =>
  assert.throws(() => verifyAppStoreJws(jws, NOW), (e: unknown) => e instanceof AppStoreJwsError && e.problem === problem, problem);

describe("App Store JWS", () => {
  let chain: TestChain;
  let restore: () => void;
  before(() => {
    chain = testChain();
    restore = setAppleRootForTests(chain.root.cert);
  });
  after(() => restore());

  it("pins Apple's real root", () => {
    const root = new X509Certificate(APPLE_ROOT_CA_G3_PEM);
    assert.equal(root.fingerprint256, APPLE_ROOT_CA_G3_SHA256);
    assert.match(root.subject, /CN=Apple Root CA - G3/);
    assert.equal(root.ca, true);
    assert.deepEqual(extensionOids(root.raw), ["2.5.29.14", "2.5.29.19", "2.5.29.15"], "the DER reader reads a real certificate");
  });

  it("its chain rules accept Apple's real production certificates, and only under Apple's root", () => {
    const root = new X509Certificate(APPLE_ROOT_CA_G3_PEM).raw.toString("base64");
    const undo = setAppleRootForTests(null);
    try {
      assert.match(checkAppStoreChain([APPLE_REAL_LEAF, APPLE_REAL_INTERMEDIATE, root]).leaf.subject, /Receipt Signing/);
      assert.throws(() => checkAppStoreChain([APPLE_REAL_INTERMEDIATE, APPLE_REAL_LEAF, root]), AppStoreJwsError);
    } finally {
      undo();
    }
    assert.throws(() => checkAppStoreChain([APPLE_REAL_LEAF, APPLE_REAL_INTERMEDIATE, root]), AppStoreJwsError, "not under the test root");
  });

  it("accepts a payload signed by the pinned chain", () => {
    assert.deepEqual(verifyAppStoreJws(signStoreJws(chain, payload), NOW), payload);
  });

  it("refuses the same payload against Apple's real root (the test chain is only trusted by the seam)", () => {
    const undo = setAppleRootForTests(null);
    try {
      refused(signStoreJws(chain, payload), "chain");
    } finally {
      undo();
    }
  });

  it("refuses the test seam in a production app", () => {
    const previous = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    try {
      assert.throws(() => setAppleRootForTests(chain.root.cert), /refused in production/);
    } finally {
      if (previous === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = previous;
    }
  });

  it("refuses a forged chain with the same names and marker extensions", () => {
    refused(signStoreJws(testChain(), payload), "chain");
  });

  it("refuses the real root pasted onto a forged chain", () => {
    const forged = testChain();
    const x5c = [forged.leaf, forged.intermediate, chain.root].map((c) => c.cert.raw.toString("base64"));
    refused(signStoreJws(forged, payload, { x5c }), "chain");
  });

  it("refuses a leaf issued by anyone but the intermediate", () => {
    const leaf = testCertificate({ cn: "Test Store Signing", ca: false, issuer: chain.root, oids: [APPLE_LEAF_OID] });
    refused(signStoreJws({ ...chain, leaf }, payload), "chain");
    // The right issuer name, but signed with another key.
    const impostor = testCertificate({ cn: "Test Store Signing", ca: false, issuer: chain.intermediate, oids: [APPLE_LEAF_OID], signWith: testChain().intermediate.key });
    refused(signStoreJws({ ...chain, leaf: impostor }, payload), "chain");
  });

  it("refuses certificates without Apple's marker extensions, or an intermediate that is not a CA", () => {
    const plainLeaf = testCertificate({ cn: "Developer ID", ca: false, issuer: chain.intermediate });
    refused(signStoreJws({ ...chain, leaf: plainLeaf }, payload), "certificate");
    const plainIntermediate = testCertificate({ cn: "Other CA", ca: true, issuer: chain.root });
    const leaf = testCertificate({ cn: "Test Store Signing", ca: false, issuer: plainIntermediate, oids: [APPLE_LEAF_OID] });
    refused(signStoreJws({ ...chain, intermediate: plainIntermediate, leaf }, payload), "certificate");
    // A leaf used as an intermediate: a holder of one signing certificate cannot mint another.
    const minted = testCertificate({ cn: "Minted", ca: false, issuer: chain.leaf, oids: [APPLE_LEAF_OID] });
    refused(signStoreJws({ root: chain.root, intermediate: chain.leaf, leaf: minted }, payload), "certificate");
  });

  it("refuses a wrong key, a changed payload and a changed header", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    refused(signStoreJws(chain, payload, {}, other), "signature");
    const [h, , s] = signStoreJws(chain, payload).split(".");
    const changed = Buffer.from(JSON.stringify({ ...payload, transactionId: "2" })).toString("base64url");
    refused(`${h}.${changed}.${s}`, "signature");
    const [, p, sig] = signStoreJws(chain, payload).split(".");
    const head = Buffer.from(JSON.stringify({ alg: "ES256", kid: "x", x5c: [chain.leaf, chain.intermediate, chain.root].map((c) => c.cert.raw.toString("base64")) })).toString("base64url");
    refused(`${head}.${p}.${sig}`, "signature");
  });

  it("refuses alg none, HS256 and a missing or short chain", () => {
    refused(signStoreJws(chain, payload, { alg: "none" }), "algorithm");
    refused(signStoreJws(chain, payload, { alg: "HS256" }), "algorithm");
    refused(signStoreJws(chain, payload, { x5c: undefined }), "chain");
    refused(signStoreJws(chain, payload, { x5c: [chain.leaf.cert.raw.toString("base64")] }), "chain");
    refused(signStoreJws(chain, payload, { x5c: ["AAAA", "AAAA", "AAAA"] }), "chain");
  });

  it("refuses garbage", () => {
    for (const bad of ["", "a.b", "a.b.c.d", "..", "%%.%%.%%", `${"a".repeat(200_001)}.b.c`]) refused(bad, "malformed");
    refused("bm90anNvbg.bm90anNvbg.AAAA", "malformed");
  });

  it("checks the certificates' dates at the signing time, not now", () => {
    const old = testChain({ leaf: { from: new Date("2024-01-01T00:00:00Z"), to: new Date("2025-01-01T00:00:00Z") } });
    const undo = setAppleRootForTests(old.root.cert);
    try {
      const inside = { ...payload, signedDate: Date.parse("2024-06-01T00:00:00Z") };
      assert.equal(verifyAppStoreJws(signStoreJws(old, inside), NOW).signedDate, inside.signedDate, "signed while valid");
      refused(signStoreJws(old, payload), "expired");
      refused(signStoreJws(old, { ...payload, signedDate: Date.parse("2023-01-01T00:00:00Z") }), "expired");
    } finally {
      undo();
    }
  });

  it("needs a signing time that is not in the future", () => {
    refused(signStoreJws(chain, { transactionId: "1" }), "signed_date");
    refused(signStoreJws(chain, { ...payload, signedDate: "soon" }), "signed_date");
    refused(signStoreJws(chain, { ...payload, signedDate: NOW.getTime() + 3_600_000 }), "signed_date");
  });

  it("reads extension OIDs strictly", () => {
    assert.deepEqual(extensionOids(chain.intermediate.cert.raw), ["2.5.29.19", "2.5.29.15", APPLE_INTERMEDIATE_OID]);
    assert.throws(() => extensionOids(chain.leaf.cert.raw.subarray(0, 40)));
    assert.throws(() => extensionOids(Buffer.concat([chain.leaf.cert.raw, Buffer.from([0])])));
  });
});
