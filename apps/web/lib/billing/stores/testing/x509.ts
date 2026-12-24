// Test certificates, generated at test time (no private key is ever committed): a minimal DER writer for the three
// certificates of an App Store chain, and the JWS signer that goes with them. Never imported by app code.
import { createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { APPLE_INTERMEDIATE_OID, APPLE_LEAF_OID } from "../apple/jws";

const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const len = Buffer.from(body.length.toString(16).padStart(body.length > 0xffff ? 6 : body.length > 0xff ? 4 : 2, "0"), "hex");
  return Buffer.concat([Buffer.from([tag, 0x80 | len.length]), len, body]);
};
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
const int = (b: Buffer) => tlv(0x02, b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const oid = (dotted: string): Buffer => {
  const [a, b, ...rest] = dotted.split(".").map(Number) as [number, number, ...number[]];
  const bytes: number[] = [];
  for (const n of [a * 40 + b, ...rest]) {
    const group = [n % 128];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) group.unshift((v % 128) | 0x80);
    bytes.push(...group);
  }
  return tlv(0x06, Buffer.from(bytes));
};
const time = (d: Date) => tlv(0x18, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z"));
const name = (cn: string) => seq(tlv(0x31, seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn)))));
const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const ext = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), tlv(0x04, value));

export type TestCert = { cert: X509Certificate; key: KeyObject; cn: string };
type CertOptions = { cn: string; issuer?: TestCert; ca: boolean; oids?: string[]; from?: Date; to?: Date; curve?: "P-256" | "P-384"; signWith?: KeyObject };

export function testCertificate(o: CertOptions): TestCert {
  const pair = generateKeyPairSync("ec", { namedCurve: o.curve ?? "P-256" });
  const extensions = [
    ext("2.5.29.19", true, seq(...(o.ca ? [bool(true)] : []))),
    ext("2.5.29.15", true, tlv(0x03, o.ca ? Buffer.from([1, 0x06]) : Buffer.from([7, 0x80]))),
    ...(o.oids ?? []).map((id) => ext(id, false, tlv(0x05))),
  ];
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))),
    int(Buffer.concat([Buffer.from([0x11]), randomBytes(7)])),
    ECDSA_SHA256,
    name(o.issuer?.cn ?? o.cn),
    seq(time(o.from ?? new Date("2020-01-01T00:00:00Z")), time(o.to ?? new Date("2040-01-01T00:00:00Z"))),
    name(o.cn),
    pair.publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(...extensions)),
  );
  const signature = sign("sha256", tbs, o.signWith ?? o.issuer?.key ?? pair.privateKey);
  return { cert: new X509Certificate(seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), signature))), key: pair.privateKey, cn: o.cn };
}

export type TestChain = { root: TestCert; intermediate: TestCert; leaf: TestCert };

/** A chain shaped like the App Store's (marker extensions included). `over` breaks one certificate of it. */
export function testChain(over: { root?: Partial<CertOptions>; intermediate?: Partial<CertOptions>; leaf?: Partial<CertOptions> } = {}): TestChain {
  const root = testCertificate({ cn: "Test Root CA", ca: true, ...over.root });
  const intermediate = testCertificate({ cn: "Test Intermediate CA", ca: true, issuer: root, oids: [APPLE_INTERMEDIATE_OID], ...over.intermediate });
  const leaf = testCertificate({ cn: "Test Store Signing", ca: false, issuer: intermediate, oids: [APPLE_LEAF_OID], ...over.leaf });
  return { root, intermediate, leaf };
}

const b64u = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** Signs `payload` the way the App Store does. `header` overrides header fields (forgeries). */
export function signStoreJws(chain: TestChain, payload: Record<string, unknown>, header: Record<string, unknown> = {}, key: KeyObject = chain.leaf.key): string {
  const x5c = [chain.leaf, chain.intermediate, chain.root].map((c) => c.cert.raw.toString("base64"));
  const input = `${b64u({ alg: "ES256", x5c, ...header })}.${b64u(payload)}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** A PEM P-256 key for the API-key style JWTs (App Store Server API, Sign in with Apple). */
export function testP256Pem(): string {
  return generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

export function testRsa(): { privatePem: string; privateKey: KeyObject; jwk: Record<string, unknown> } {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return { privatePem, privateKey: createPrivateKey(privatePem), jwk: pair.publicKey.export({ format: "jwk" }) as Record<string, unknown> };
}
