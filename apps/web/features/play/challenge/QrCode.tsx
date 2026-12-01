"use client";
// The challenge link as a QR code (phase-09 plan §4.4, §7.11): `uqr` (MIT, THIRD_PARTY.md) is imported dynamically, so
// only the creator's share page downloads it, after first paint. One SVG path of dark modules (crisp at any size),
// `role="img"` with the URL as its label. Hidden at ≤ 600 px wide by the page's CSS (you can't scan your own phone).
import { useEffect, useState } from "react";

/** The dark modules as one path (`M x y h1 v1 h-1 z` per module). */
export function qrPath(data: readonly (readonly boolean[])[]): string {
  let d = "";
  data.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return d;
}

export function QrCode({ value, label }: { value: string; label: string }) {
  const [qr, setQr] = useState<{ size: number; path: string; value: string } | null>(null);
  useEffect(() => {
    let live = true;
    void import("uqr").then(({ encode }) => {
      if (!live) return;
      const out = encode(value, { ecc: "M", border: 0 });
      setQr({ size: out.size, path: qrPath(out.data), value });
    });
    return () => {
      live = false;
    };
  }, [value]);
  const ready = qr && qr.value === value;
  return (
    <div className="ch-qrbox" role="img" aria-label={label} data-testid="challenge-qr" data-ready={ready ? "" : undefined}>
      {ready ? (
        <svg viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" aria-hidden="true" focusable="false">
          <path d={qr.path} fill="#1a1a1a" />
        </svg>
      ) : null}
    </div>
  );
}
