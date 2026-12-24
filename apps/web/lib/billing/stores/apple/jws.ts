// Verifies what the App Store signs: a compact JWS whose x5c header carries its own certificate chain (StoreKit 2
// `jwsRepresentation`, App Store Server Notifications V2, App Store Server API answers). Pure apart from the pinned root.
//
// The payload is attacker-controlled until every one of these holds:
//   1. three parts, alg ES256 (never "none", never an HMAC), exactly three certificates;
//   2. the third certificate IS the root we pin (./root.ts), byte for byte; its own claims are never used;
//   3. the intermediate is a CA certificate issued and signed by that root, the leaf is not a CA and is issued and
//      signed by the intermediate, and both carry Apple's marker extensions (so another certificate of the same root,
//      e.g. a developer's, cannot sign purchases);
//   4. the signature over header.payload verifies with the leaf's P-256 key;
//   5. all three certificates were valid when Apple signed (`signedDate`), and that time is not in the future.
// Certificate revocation is not checked online (Apple's own libraries make that optional): a revoked signing
// certificate would need a new release or the switch turned off. docs/runbooks/store-billing.md says so.
import { verify, X509Certificate } from "node:crypto";
import { isProductionApp } from "../../app-env";
import { extensionOids } from "../der";
import { APPLE_ROOT_CA_G3_PEM } from "./root";

/** Apple's marker extensions: "Mac App Store Receipt Signing" on the leaf, "WWDR intermediate" on the intermediate. */
export const APPLE_LEAF_OID = "1.2.840.113635.100.6.11.1";
export const APPLE_INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";

const MAX_JWS_LENGTH = 200_000;
/** Clock differences between Apple and us. */
export const SIGNED_DATE_SKEW_MS = 5 * 60_000;

export type JwsProblem = "malformed" | "algorithm" | "chain" | "certificate" | "expired" | "signature" | "signed_date";

/** Why a payload was refused. The message names the check, never the payload. */
export class AppStoreJwsError extends Error {
  constructor(readonly problem: JwsProblem) {
    super(`App Store signature refused: ${problem}`);
    this.name = "AppStoreJwsError";
  }
}

let testRoot: X509Certificate | null = null;

/** Test seam: trust a generated root instead of Apple's (never in a production app). Returns a restore function. */
export function setAppleRootForTests(root: X509Certificate | null): () => void {
  if (root && isProductionApp(process.env)) throw new Error("setAppleRootForTests is refused in production");
  const previous = testRoot;
  testRoot = root;
  return () => {
    testRoot = previous;
  };
}

let appleRoot: X509Certificate | null = null;
const trustedRoot = (): X509Certificate => testRoot ?? (appleRoot ??= new X509Certificate(APPLE_ROOT_CA_G3_PEM));

function part(text: string): unknown {
  try {
    return JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new AppStoreJwsError("malformed");
  }
}

function certificateOf(value: unknown): X509Certificate {
  if (typeof value !== "string" || value.length > 10_000) throw new AppStoreJwsError("chain");
  try {
    return new X509Certificate(Buffer.from(value, "base64"));
  } catch {
    throw new AppStoreJwsError("chain");
  }
}

function hasExtension(cert: X509Certificate, oid: string): boolean {
  try {
    return extensionOids(cert.raw).includes(oid);
  } catch {
    return false;
  }
}

const issued = (cert: X509Certificate, issuer: X509Certificate) => cert.checkIssued(issuer) && cert.verify(issuer.publicKey);
const validAt = (cert: X509Certificate, at: number) => Date.parse(cert.validFrom) <= at + 60_000 && Date.parse(cert.validTo) >= at - 60_000;

/**
 * Checks 1 (count), 2 and 3 of the header above for a sent chain, leaf first; returns the leaf and the intermediate.
 * Separate so the rules can be run over Apple's own published certificates.
 */
export function checkAppStoreChain(x5c: unknown): { leaf: X509Certificate; intermediate: X509Certificate; root: X509Certificate } {
  if (!Array.isArray(x5c) || x5c.length !== 3) throw new AppStoreJwsError("chain");
  const [leaf, intermediate, sentRoot] = x5c.map(certificateOf) as [X509Certificate, X509Certificate, X509Certificate];
  const root = trustedRoot();
  if (!sentRoot.raw.equals(root.raw)) throw new AppStoreJwsError("chain");
  if (!intermediate.ca || leaf.ca) throw new AppStoreJwsError("certificate");
  if (!issued(intermediate, root) || !issued(leaf, intermediate)) throw new AppStoreJwsError("chain");
  if (!hasExtension(leaf, APPLE_LEAF_OID) || !hasExtension(intermediate, APPLE_INTERMEDIATE_OID)) throw new AppStoreJwsError("certificate");
  const key = leaf.publicKey;
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new AppStoreJwsError("certificate");
  return { leaf, intermediate, root };
}

/** The verified payload (its shape is the caller's to check). Throws AppStoreJwsError. */
export function verifyAppStoreJws(jws: string, now: Date): Record<string, unknown> {
  if (jws.length > MAX_JWS_LENGTH) throw new AppStoreJwsError("malformed");
  const parts = jws.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) throw new AppStoreJwsError("malformed");
  const [head, body, sig] = parts as [string, string, string];

  const header = part(head) as { alg?: unknown; x5c?: unknown } | null;
  if (!header || typeof header !== "object") throw new AppStoreJwsError("malformed");
  if (header.alg !== "ES256") throw new AppStoreJwsError("algorithm");
  const { leaf, intermediate, root } = checkAppStoreChain(header.x5c);
  const key = leaf.publicKey;

  const signature = Buffer.from(sig, "base64url");
  if (signature.length !== 64 || !verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, signature)) {
    throw new AppStoreJwsError("signature");
  }

  const payload = part(body);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new AppStoreJwsError("malformed");
  const signedDate = (payload as { signedDate?: unknown }).signedDate;
  if (typeof signedDate !== "number" || !Number.isFinite(signedDate) || signedDate <= 0) throw new AppStoreJwsError("signed_date");
  if (signedDate > now.getTime() + SIGNED_DATE_SKEW_MS) throw new AppStoreJwsError("signed_date");
  if (![leaf, intermediate, root].every((c) => validAt(c, signedDate))) throw new AppStoreJwsError("expired");
  return payload as Record<string, unknown>;
}
