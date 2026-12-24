/**
 * SVG icons to Android VectorDrawable. Strokes stay strokes, nothing is rasterised.
 *
 * Android's PathParser is not a full SVG parser: it does not split arc flags written without a separator
 * ("a1 1 0 011 1" becomes the numbers 1 1 0 11 1), so every path is parsed with the SVG grammar and written again with
 * one space between all numbers.
 */
export type Cmd = { op: string; args: number[] };
export type Shape = { cmds: Cmd[] };
export type Icon = { viewBox: number; stroke: { width: number } | null; shapes: Shape[] };

const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Strict SVG path grammar. Repeated argument groups become separate commands. */
export function parsePath(d: string): Cmd[] {
  const out: Cmd[] = [];
  let i = 0;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i]!)) i++;
  };
  const num = () => {
    skip();
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(d.slice(i));
    if (!m) throw new Error(`path: number expected at ${i} in "${d}"`);
    i += m[0].length;
    return Number(m[0]);
  };
  const flag = () => {
    skip();
    const c = d[i++];
    if (c !== "0" && c !== "1") throw new Error(`path: arc flag expected at ${i - 1} in "${d}"`);
    return Number(c);
  };
  skip();
  while (i < d.length) {
    let op = d[i]!;
    const n = ARITY[op.toUpperCase()];
    if (n === undefined) throw new Error(`path: unknown command "${op}" in "${d}"`);
    i++;
    if (n === 0) {
      out.push({ op, args: [] });
      skip();
      continue;
    }
    do {
      const args: number[] = [];
      for (let k = 0; k < n; k++) args.push(op.toUpperCase() === "A" && (k === 3 || k === 4) ? flag() : num());
      out.push({ op, args });
      if (op === "M") op = "L";
      if (op === "m") op = "l";
      skip();
    } while (i < d.length && /[\d.+-]/.test(d[i]!));
  }
  if (out[0] && out[0].op.toUpperCase() !== "M") throw new Error(`path must start with a move: "${d}"`);
  return out;
}

/** At most 4 decimals, no exponent, no trailing zeros. */
const fmt = (n: number): string => {
  const s = n.toFixed(4).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
};

export const formatPath = (cmds: Cmd[]): string => cmds.map((c) => (c.args.length ? `${c.op} ${c.args.map(fmt).join(" ")}` : c.op)).join(" ");

const attrs = (s: string): Record<string, string> => Object.fromEntries([...s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));

const ellipse = (cx: number, cy: number, rx: number, ry: number): Cmd[] => [
  { op: "M", args: [cx - rx, cy] },
  { op: "a", args: [rx, ry, 0, 1, 0, 2 * rx, 0] },
  { op: "a", args: [rx, ry, 0, 1, 0, -2 * rx, 0] },
  { op: "Z", args: [] },
];

function rect(x: number, y: number, w: number, h: number, r: number): Cmd[] {
  const l = (op: string, v: number): Cmd => ({ op, args: [v] });
  const arc = (dx: number, dy: number): Cmd => ({ op: "a", args: [r, r, 0, 0, 1, dx, dy] });
  if (r === 0) return [{ op: "M", args: [x, y] }, l("h", w), l("v", h), l("h", -w), { op: "Z", args: [] }];
  return [
    { op: "M", args: [x + r, y] }, l("h", w - 2 * r), arc(r, r), l("v", h - 2 * r), arc(-r, r), l("h", 2 * r - w), arc(-r, -r), l("v", 2 * r - h), arc(r, -r), { op: "Z", args: [] },
  ];
}

function points(s: string, close: boolean): Cmd[] {
  const n = s.trim().split(/[\s,]+/).map(Number);
  const out: Cmd[] = [];
  for (let i = 0; i < n.length; i += 2) out.push({ op: i ? "L" : "M", args: [n[i]!, n[i + 1]!] });
  if (close) out.push({ op: "Z", args: [] });
  return out;
}

const SVG_ALLOWED = new Set(["class", "xmlns", "width", "height", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"]);

/** The outline of one shape element. `paint` are attributes the caller reads itself; any other one is an error. */
function outline(tag: string, e: Record<string, string>, paint: readonly string[] = []): Cmd[] {
  const n = (k: string, or?: number) => {
    const v = e[k] === undefined ? or : Number(e[k]);
    if (v === undefined || Number.isNaN(v)) throw new Error(`<${tag} ${k}> is missing`);
    return v;
  };
  const only = (...keys: string[]) => {
    for (const k of Object.keys(e)) if (!keys.includes(k) && !paint.includes(k)) throw new Error(`<${tag} ${k}> is not supported`);
  };
  switch (tag) {
    case "path": only("d"); return parsePath(e.d!);
    case "circle": only("cx", "cy", "r"); return ellipse(n("cx"), n("cy"), n("r"), n("r"));
    case "ellipse": only("cx", "cy", "rx", "ry"); return ellipse(n("cx"), n("cy"), n("rx"), n("ry"));
    case "rect":
      only("x", "y", "width", "height", "rx", "ry");
      if (n("rx", 0) !== n("ry", n("rx", 0))) throw new Error("<rect> with rx different from ry is not supported");
      return rect(n("x", 0), n("y", 0), n("width"), n("height"), n("rx", 0));
    case "line": only("x1", "y1", "x2", "y2"); return [{ op: "M", args: [n("x1"), n("y1")] }, { op: "L", args: [n("x2"), n("y2")] }];
    case "polyline": only("points"); return points(e.points!, false);
    case "polygon": only("points"); return points(e.points!, true);
    default: throw new Error(`<${tag}> is not supported`);
  }
}

/** Reads the small part of SVG that Lucide and our own icons use, and throws on anything else. */
export function parseSvg(svg: string): Icon {
  const s = svg.replace(/<!--[\s\S]*?-->/g, "").trim();
  const root = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/.exec(s);
  if (!root) throw new Error("no <svg> root");
  const a = attrs(root[1]!);
  for (const k of Object.keys(a)) if (!SVG_ALLOWED.has(k)) throw new Error(`<svg ${k}> is not supported`);
  const box = (a.viewBox ?? "").split(/\s+/).map(Number);
  if (box.length !== 4 || box[0] !== 0 || box[1] !== 0 || box[2] !== box[3]) throw new Error(`viewBox must be square and start at 0: "${a.viewBox}"`);
  const stroked = a.fill === "none";
  if (stroked && (a.stroke !== "currentColor" || a["stroke-linecap"] !== "round" || a["stroke-linejoin"] !== "round")) throw new Error("outline icons need currentColor and round caps and joins");
  if (!stroked && a.fill !== "currentColor") throw new Error("filled icons need fill currentColor");

  const shapes: Shape[] = [];
  let rest = root[2]!;
  for (const m of root[2]!.matchAll(/<(\w+)\b([^>]*?)\/>/g)) {
    rest = rest.replace(m[0], "");
    shapes.push({ cmds: outline(m[1]!, attrs(m[2]!)) });
  }
  if (rest.trim()) throw new Error(`unread SVG content: ${rest.trim().slice(0, 80)}`);
  if (!shapes.length) throw new Error("empty icon");
  return { viewBox: box[2]!, stroke: stroked ? { width: Number(a["stroke-width"]) } : null, shapes };
}

/** A line from (x1, y1) to (x2, y2) in the units of the picture. */
export type Gradient = { x1: number; y1: number; x2: number; y2: number; stops: { offset: number; color: string }[] };

/** A coloured picture made of plain fills, bottom to top. With a gradient, `color` is its first stop. */
export type Picture = { width: number; height: number; fills: { cmds: Cmd[]; color: string; gradient?: Gradient; alpha: number; evenOdd: boolean }[] };

/** "#abc" or "#AABBCC" -> "#AABBCC", null for anything else. */
const hexColor = (v = ""): string | null => (/^#([\da-f]{3}|[\da-f]{6})$/i.test(v) ? `#${(v.length === 4 ? [...v.slice(1)].map((c) => c + c).join("") : v.slice(1)).toUpperCase()}` : null);

function gradient(e: Record<string, string>): Gradient {
  const at = [e.x1, e.y1, e.x2, e.y2].map(Number);
  if (Object.keys(e).sort().join() !== "gradientUnits,id,x1,x2,y1,y2" || e.gradientUnits !== "userSpaceOnUse" || at.some(Number.isNaN)) throw new Error("<linearGradient> is only supported with an id, userSpaceOnUse, x1, y1, x2 and y2");
  return { x1: at[0]!, y1: at[1]!, x2: at[2]!, y2: at[3]!, stops: [] };
}

/** They change nothing without a style sheet or a blend mode, which the reader refuses. */
const NO_EFFECT = ["class", "id", "isolation"];

/**
 * Reads a picture of filled shapes in groups, like the owner's badges. VectorDrawable has no group opacity, so the
 * opacity of a group is passed on to its shapes: the same picture as long as they do not overlap, which the tests
 * check by comparing pixels. Linear gradients work when they come before the shapes. Filters, masks, clips, other
 * gradients, strokes, styles and transforms are errors.
 */
export function parsePicture(svg: string): Picture {
  const s = svg.replace(/<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!--[\s\S]*?-->/g, "").trim();
  if (s.replace(/<[^<>]*>/g, "").trim()) throw new Error("text in the picture");
  let box: number[] | undefined;
  const fills: Picture["fills"] = [];
  const stack: Omit<Picture["fills"][number], "cmds">[] = [{ color: "#000000", alpha: 1, evenOdd: false }];
  const gradients = new Map<string, Gradient>();
  let open: Gradient | undefined;
  for (const [, close, tag, body, empty] of s.matchAll(/<(\/?)(\w+)\b([^<>]*?)(\/?)>/g)) {
    if (close) {
      if (tag === "g") stack.pop();
      if (tag === "linearGradient") open = undefined;
      continue;
    }
    const e = attrs(body!);
    if (tag === "defs") continue;
    if (tag === "linearGradient") {
      open = gradient(e);
      gradients.set(e.id!, open);
      continue;
    }
    if (tag === "stop" && open) {
      const color = hexColor(e["stop-color"]);
      const offset = Number(e.offset);
      if (!color || Number.isNaN(offset) || Object.keys(e).length !== 2) throw new Error("<stop> is only supported with an offset and a stop-color");
      open.stops.push({ offset, color });
      continue;
    }
    if (tag === "svg") {
      for (const k of Object.keys(e)) if (!["xmlns", "class", "width", "height", "viewBox"].includes(k)) throw new Error(`<svg ${k}> is not supported`);
      box = (e.viewBox ?? "").split(/\s+/).map(Number);
      if (box.length !== 4 || box[0] !== 0 || box[1] !== 0) throw new Error(`viewBox must start at 0: "${e.viewBox}"`);
      continue;
    }
    const up = stack.at(-1)!;
    const from = gradients.get(/^url\(#([\w-]+)\)$/.exec(e.fill ?? "")?.[1] ?? "");
    const color = e.fill === undefined ? up.color : e.fill === "none" ? "none" : from ? (from.stops[0]?.color ?? null) : hexColor(e.fill);
    if (color === null) throw new Error(`fill "${e.fill}" is not supported`);
    const shade = e.fill === undefined ? up.gradient : from;
    const rule = e["fill-rule"];
    const paint = { color, ...(shade && { gradient: shade }), alpha: up.alpha * Number(e.opacity ?? 1), evenOdd: rule === undefined ? up.evenOdd : rule === "evenodd" };
    if (tag === "g") {
      for (const k of Object.keys(e)) if (!["fill", "opacity", "fill-rule", ...NO_EFFECT].includes(k)) throw new Error(`<g ${k}> is not supported`);
      if (!empty) stack.push(paint);
      continue;
    }
    const cmds = outline(tag!, e, ["fill", "opacity", "fill-rule", ...NO_EFFECT]);
    if (paint.color !== "none") fills.push({ cmds, ...paint });
  }
  if (!box || stack.length !== 1 || !fills.length) throw new Error("not a complete picture");
  return { width: box[2]!, height: box[3]!, fills };
}

/**
 * A square of this side holds the picture in its middle, as an <img> in a square box shows it on the web. `canvas` is
 * how many times larger the square is than the picture: the empty edge of a splash icon.
 */
const square = (p: Picture, canvas = 1) => {
  const side = Number((Math.max(p.width, p.height) * canvas).toFixed(4));
  return { side, dx: (side - p.width) / 2, dy: (side - p.height) / 2 };
};

export function pictureToVectorDrawable(p: Picture, header: string, { dp = 24, canvas = 1 } = {}): string {
  const { side, dx, dy } = square(p, canvas);
  const paths = p.fills.map((f) => {
    const a = [`android:pathData="${formatPath(f.cmds)}"`];
    if (!f.gradient) a.push(`android:fillColor="#FF${f.color.slice(1)}"`);
    if (f.alpha !== 1) a.push(`android:fillAlpha="${fmt(f.alpha)}"`);
    if (f.evenOdd) a.push(`android:fillType="evenOdd"`);
    const open = `        <path\n${a.map((x) => `            ${x}`).join("\n")}`;
    if (!f.gradient) return `${open} />`;
    const g = f.gradient;
    return `${open}>
            <aapt:attr name="android:fillColor">
                <gradient
                    android:type="linear"
                    android:startX="${fmt(g.x1)}"
                    android:startY="${fmt(g.y1)}"
                    android:endX="${fmt(g.x2)}"
                    android:endY="${fmt(g.y2)}">
${g.stops.map((x) => `                    <item android:offset="${fmt(x.offset)}" android:color="#FF${x.color.slice(1)}" />`).join("\n")}
                </gradient>
            </aapt:attr>
        </path>`;
  });
  // Lint counts characters. These are curves of small pictures, drawn at most a few times.
  const long = p.fills.some((f) => formatPath(f.cmds).length > 800);
  const aapt = p.fills.some((f) => f.gradient);
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${header} -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"${aapt ? '\n    xmlns:aapt="http://schemas.android.com/aapt"' : ""}${long ? '\n    xmlns:tools="http://schemas.android.com/tools"' : ""}
    android:width="${dp}dp"
    android:height="${dp}dp"
    android:viewportWidth="${side}"
    android:viewportHeight="${side}"${long ? '\n    tools:ignore="VectorPath"' : ""}>
    <group
        android:translateX="${fmt(dx)}"
        android:translateY="${fmt(dy)}">
${paths.join("\n")}
    </group>
</vector>
`;
}

export function pictureToSvg(p: Picture, header: string, size = 24): string {
  const { side, dx, dy } = square(p);
  const gradients = [...new Set(p.fills.flatMap((f) => f.gradient ?? []))];
  const defs = gradients.map(
    (g, i) =>
      `  <defs><linearGradient id="g${i}" gradientUnits="userSpaceOnUse" x1="${fmt(g.x1)}" y1="${fmt(g.y1)}" x2="${fmt(g.x2)}" y2="${fmt(g.y2)}">${g.stops.map((x) => `<stop offset="${fmt(x.offset)}" stop-color="${x.color}"/>`).join("")}</linearGradient></defs>\n`,
  );
  return `<!-- ${header} -->
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${side} ${side}">
${defs.join("")}  <g transform="translate(${fmt(dx)} ${fmt(dy)})">
${p.fills.map((f) => `    <path d="${formatPath(f.cmds)}" fill="${f.gradient ? `url(#g${gradients.indexOf(f.gradient)})` : f.color}"${f.alpha !== 1 ? ` fill-opacity="${fmt(f.alpha)}"` : ""}${f.evenOdd ? ' fill-rule="evenodd"' : ""}/>`).join("\n")}
  </g>
</svg>
`;
}

/** A 24 dp VectorDrawable. The colour is black: tint it in Compose. */
export function toVectorDrawable(icon: Icon, header: string): string {
  const paint = icon.stroke
    ? [`android:strokeColor="#FF000000"`, `android:strokeWidth="${fmt(icon.stroke.width)}"`, `android:strokeLineCap="round"`, `android:strokeLineJoin="round"`]
    : [`android:fillColor="#FF000000"`];
  const paths = icon.shapes.map((s) => `    <path\n${[`android:pathData="${formatPath(s.cmds)}"`, ...paint].map((p) => `        ${p}`).join("\n")} />`);
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${header} -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="${icon.viewBox}"
    android:viewportHeight="${icon.viewBox}">
${paths.join("\n")}
</vector>
`;
}

/** The SVG for the iOS asset catalogue: same shapes, 24 by 24, plain black because it is a template image. */
export function toTemplateSvg(icon: Icon, header: string): string {
  const paint = icon.stroke ? `fill="none" stroke="#000000" stroke-width="${fmt(icon.stroke.width)}" stroke-linecap="round" stroke-linejoin="round"` : `fill="#000000"`;
  return `<!-- ${header} -->
<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 ${icon.viewBox} ${icon.viewBox}" ${paint}>
${icon.shapes.map((s) => `  <path d="${formatPath(s.cmds)}"/>`).join("\n")}
</svg>
`;
}

/**
 * Splits numbers the way android.graphics.PathParser (and androidx PathParser) does: at a space, a comma, a minus that
 * does not follow an exponent, or a second dot. Used by the tests to read our drawables as a phone would.
 */
export function parsePathLikeAndroid(d: string): Cmd[] {
  const out: Cmd[] = [];
  for (const m of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const op = m[1]!;
    const args: number[] = [];
    let cur = "";
    let dot = false;
    const push = () => {
      if (cur) args.push(Number.parseFloat(cur));
      cur = "";
      dot = false;
    };
    for (const c of m[2]!) {
      if (/[\s,]/.test(c)) push();
      else if (c === "-" && cur) { push(); cur = c; }
      else if (c === "." && dot) { push(); cur = c; dot = true; }
      else { cur += c; if (c === ".") dot = true; }
    }
    push();
    const n = ARITY[op.toUpperCase()]!;
    if (n === 0) out.push({ op, args: [] });
    else for (let k = 0; k + n <= args.length; k += n) out.push({ op: k && op === "M" ? "L" : k && op === "m" ? "l" : op, args: args.slice(k, k + n) });
  }
  return out;
}

/** Reads a VectorDrawable back into an SVG document, for the picture comparison. */
export function vectorDrawableToSvg(xml: string): string {
  const get = (s: string, k: string) => new RegExp(`android:${k}="([^"]*)"`).exec(s)?.[1];
  const head = /<vector\b[^>]*>/.exec(xml)![0];
  const move = [get(xml, "translateX") ?? 0, get(xml, "translateY") ?? 0].join(" ");
  const defs: string[] = [];
  const paths = [...xml.matchAll(/<path\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/path>)/g)].map((m) => {
    const p = m[0];
    const g = /<gradient\b[^>]*>/.exec(p)?.[0];
    if (g) defs.push(`<linearGradient id="g${defs.length}" gradientUnits="userSpaceOnUse" x1="${get(g, "startX")}" y1="${get(g, "startY")}" x2="${get(g, "endX")}" y2="${get(g, "endY")}">${[...p.matchAll(/<item\b[^>]*>/g)].map(([i]) => `<stop offset="${get(i, "offset")}" stop-color="#${get(i, "color")!.slice(3)}"/>`).join("")}</linearGradient>`);
    const cmds = parsePathLikeAndroid(get(p, "pathData")!);
    const color = (v?: string) => (v ? `#${v.slice(3)}` : "none");
    return `<path d="${formatPath(cmds)}" fill="${g ? `url(#g${defs.length - 1})` : color(get(p, "fillColor"))}" fill-opacity="${get(p, "fillAlpha") ?? 1}" fill-rule="${get(p, "fillType") === "evenOdd" ? "evenodd" : "nonzero"}" stroke="${color(get(p, "strokeColor"))}" stroke-width="${get(p, "strokeWidth") ?? 0}" stroke-linecap="${get(p, "strokeLineCap") ?? "butt"}" stroke-linejoin="${get(p, "strokeLineJoin") ?? "miter"}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 ${get(head, "viewportWidth")} ${get(head, "viewportHeight")}"><defs>${defs.join("")}</defs><g transform="translate(${move})">${paths.join("")}</g></svg>`;
}
