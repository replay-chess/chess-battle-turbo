// The one thing node:crypto's X509Certificate does not expose: which extensions a certificate carries. A small, strict
// DER reader over the certificate's own bytes (definite lengths only, every read bounds-checked).

type Node = { tag: number; start: number; end: number; next: number };

function read(buf: Buffer, at: number, limit: number): Node {
  if (at + 2 > limit) throw new Error("der: truncated");
  const tag = buf[at]!;
  if ((tag & 0x1f) === 0x1f) throw new Error("der: long tag");
  let len = buf[at + 1]!;
  let start = at + 2;
  if (len === 0x80) throw new Error("der: indefinite length");
  if (len > 0x80) {
    const n = len & 0x7f;
    if (n > 4 || start + n > limit) throw new Error("der: bad length");
    len = buf.readUIntBE(start, n);
    start += n;
  }
  const end = start + len;
  if (end > limit) throw new Error("der: truncated");
  return { tag, start, end, next: end };
}

function children(buf: Buffer, node: Node): Node[] {
  const out: Node[] = [];
  for (let at = node.start; at < node.end; ) {
    const child = read(buf, at, node.end);
    out.push(child);
    at = child.next;
  }
  return out;
}

function oid(buf: Buffer, node: Node): string {
  const parts: number[] = [];
  let value = 0;
  for (let i = node.start; i < node.end; i++) {
    const b = buf[i]!;
    value = value * 128 + (b & 0x7f);
    if (value > Number.MAX_SAFE_INTEGER / 128) throw new Error("der: oid too large");
    if ((b & 0x80) === 0) {
      if (parts.length === 0) {
        const first = Math.min(2, Math.floor(value / 40));
        parts.push(first, value - first * 40);
      } else parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

const SEQUENCE = 0x30;
const OID = 0x06;
/** [3] EXPLICIT: TBSCertificate.extensions (RFC 5280 §4.1). */
const EXTENSIONS = 0xa3;

/** The OIDs of a DER certificate's extensions. Throws on anything malformed. */
export function extensionOids(certificate: Buffer): string[] {
  const cert = read(certificate, 0, certificate.length);
  if (cert.tag !== SEQUENCE || cert.next !== certificate.length) throw new Error("der: not a certificate");
  const tbs = children(certificate, cert)[0];
  if (!tbs || tbs.tag !== SEQUENCE) throw new Error("der: no tbsCertificate");
  const wrapper = children(certificate, tbs).find((n) => n.tag === EXTENSIONS);
  if (!wrapper) return [];
  const list = children(certificate, wrapper)[0];
  if (!list || list.tag !== SEQUENCE) throw new Error("der: bad extensions");
  return children(certificate, list).map((ext) => {
    const id = children(certificate, ext)[0];
    if (!id || id.tag !== OID) throw new Error("der: bad extension");
    return oid(certificate, id);
  });
}
