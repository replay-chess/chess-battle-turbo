// The device frame, drawn here: a plain slab with a thin metal edge and a black border. No maker's artwork, no logo.

/** Rectangle with continuous ("squircle") corners, as phone displays have them. A circle arc would show a visible kink
 *  where it meets the straight edge. Each corner starts 1.5287 r before the edge ends. */
export function slab(x: number, y: number, w: number, h: number, r: number): string {
  const R = Math.min(r, Math.min(w, h) / 2 / 1.528665);
  const f = (n: number) => n.toFixed(2);
  const [a, b, c, d, e, g, i, j] = [1.528665, 1.08849296, 0.86840694, 0.63149379, 0.07491139, 0.37282383, 0.16905956, 0].map((k) => k * R) as [number, number, number, number, number, number, number, number];
  const X = x + w;
  const Y = y + h;
  return [
    `M${f(x + a)} ${f(y)}`,
    `L${f(X - a)} ${f(y)}C${f(X - b)} ${f(y)} ${f(X - c)} ${f(y)} ${f(X - d)} ${f(y + e)}C${f(X - g)} ${f(y + i)} ${f(X - i)} ${f(y + g)} ${f(X - e)} ${f(y + d)}C${f(X - j)} ${f(y + c)} ${f(X)} ${f(y + b)} ${f(X)} ${f(y + a)}`,
    `L${f(X)} ${f(Y - a)}C${f(X)} ${f(Y - b)} ${f(X)} ${f(Y - c)} ${f(X - e)} ${f(Y - d)}C${f(X - i)} ${f(Y - g)} ${f(X - g)} ${f(Y - i)} ${f(X - d)} ${f(Y - e)}C${f(X - c)} ${f(Y)} ${f(X - b)} ${f(Y)} ${f(X - a)} ${f(Y)}`,
    `L${f(x + a)} ${f(Y)}C${f(x + b)} ${f(Y)} ${f(x + c)} ${f(Y)} ${f(x + d)} ${f(Y - e)}C${f(x + g)} ${f(Y - i)} ${f(x + i)} ${f(Y - g)} ${f(x + e)} ${f(Y - d)}C${f(x)} ${f(Y - c)} ${f(x)} ${f(Y - b)} ${f(x)} ${f(Y - a)}`,
    `L${f(x)} ${f(y + a)}C${f(x)} ${f(y + b)} ${f(x)} ${f(y + c)} ${f(x + e)} ${f(y + d)}C${f(x + i)} ${f(y + g)} ${f(x + g)} ${f(y + i)} ${f(x + d)} ${f(y + e)}C${f(x + c)} ${f(y)} ${f(x + b)} ${f(y)} ${f(x + a)} ${f(y)}Z`,
  ].join("");
}

export interface FrameGeometry {
  /** Outer box of the device. */
  x: number;
  y: number;
  width: number;
  /** Metal edge and black border, each side. */
  metal: number;
  border: number;
  /** Screen: whole pixels, so the raw picture is placed 1:1 after one good resize. */
  screenX: number;
  screenY: number;
  screenW: number;
  screenH: number;
  screenR: number;
}

/** Shares of the device's width: a phone of 71.9 mm with a 66.6 mm display, a 13-inch tablet of 215.5 mm with 198.6 mm. */
const EDGE = { phone: { metal: 0.0125, border: 0.0205 }, tablet: { metal: 0.0035, border: 0.0355 }, none: { metal: 0, border: 0 } } as const;

export function frameGeometry(o: { kind: keyof typeof EDGE; canvasW: number; top: number; share: number; rawW: number; rawH: number; points: number; corner: number }): FrameGeometry {
  const outer = Math.round(o.canvasW * o.share);
  const metal = Math.round(outer * EDGE[o.kind].metal);
  const border = Math.round(outer * EDGE[o.kind].border);
  let screenW = outer - 2 * (metal + border);
  // same parity as the canvas, so that both side margins are equal whole pixels
  if ((o.canvasW - screenW) % 2) screenW -= 1;
  const width = screenW + 2 * (metal + border);
  const x = (o.canvasW - width) / 2;
  return {
    x, y: o.top, width, metal, border,
    screenX: x + metal + border, screenY: o.top + metal + border, screenW,
    screenH: Math.round((o.rawH * screenW) / o.rawW), screenR: (o.corner * screenW) / o.points,
  };
}
