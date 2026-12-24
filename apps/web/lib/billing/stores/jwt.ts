// The two JWTs we sign ourselves (node:crypto only): ES256 for Apple's server APIs, RS256 for a Google service account.
import { createPrivateKey, sign } from "node:crypto";

const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

export function signJwt(alg: "ES256" | "RS256", privateKeyPem: string, claims: Record<string, unknown>, header: Record<string, unknown> = {}): string {
  const input = `${b64u({ alg, typ: "JWT", ...header })}.${b64u(claims)}`;
  const key = createPrivateKey(privateKeyPem);
  const signature = alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign("RSA-SHA256", Buffer.from(input), key);
  return `${input}.${signature.toString("base64url")}`;
}
