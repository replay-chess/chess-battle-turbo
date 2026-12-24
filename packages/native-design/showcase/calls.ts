/**
 * How every token is called in Swift and in Kotlin. Each name is looked up in the code that the emitters write, so this
 * list cannot show a call that does not exist.
 */
import { loadBrand } from "../src/brand";
import { parseToken, rgbHex } from "../src/color";
import { camel, num, pascal } from "../src/emit/common";
import * as kt from "../src/emit/kotlin";
import * as swift from "../src/emit/swift";
import type { Fonts } from "../src/fonts";
import type { IconMap } from "../src/icons";
import { findAssets, loadArt, loadSounds, PIECES } from "../src/assets";
import type { Tokens } from "../src/tokens";

/** [group, name, value, use, swift, kotlin] */
export type Call = [string, string, string, string, string, string];

export const colorText = (token: string): string => {
  const c = parseToken(token);
  return `#${rgbHex(c)}${c.a === 1 ? "" : ` · ${num(c.a * 100)} %`}`;
};

/** The body of a Swift or Kotlin type, to look names up in. */
function body(code: string, type: string): string {
  const at = code.search(new RegExp(`\\b(enum|struct|class|object)( class)? ${type}\\b`));
  if (at < 0) throw new Error(`showcase: the emitters no longer write ${type}`);
  const end = code.slice(at).search(/\n[})]/);
  // A Kotlin data class or enum opens with a parameter list that closes at the margin: take the block after it too.
  return code.slice(at, at + end + (code[at + end + 1] === ")" ? code.slice(at + end + 2).search(/\n\}/) + 2 : 0));
}

export function tokenCalls(t: Tokens, fonts: Fonts, icons: IconMap): Call[] {
  const found = findAssets();
  const sw = [swift.swiftColor(t), swift.swiftType(t, fonts), swift.swiftMetrics(t), swift.swiftMotion(t), swift.swiftBoard(t), swift.swiftIcon(icons), swift.swiftAssets(found), swift.swiftBrand(loadBrand())].join("\n");
  const ko = [kt.kotlinColors(t), kt.kotlinTypography(t, fonts), kt.kotlinMetrics(t), kt.kotlinMotion(t), kt.kotlinBoard(t), kt.kotlinIcon(icons), kt.kotlinAssets(found), kt.kotlinBrand(loadBrand())].join("\n");
  const bodies = new Map<string, string>();
  const has = (code: string, type: string, name: string) => {
    const key = `${code === sw ? "s" : "k"}${type}`;
    if (!bodies.has(key)) bodies.set(key, body(code, type));
    if (!new RegExp(`\\b${name}\\b`).test(bodies.get(key)!)) throw new Error(`showcase: ${type}.${name} is not in the generated ${code === sw ? "Swift" : "Kotlin"} code`);
  };
  const out: Call[] = [];
  const add = (group: string, name: string, value: string, use: string, s: [string, string, string?], k: [string, string, string?]) => {
    has(sw, s[0], s[1]);
    has(ko, k[0], k[1]);
    out.push([group, name, value, use, s[2] ?? `${s[0]}.${s[1]}`, k[2] ?? `${k[0]}.${k[1]}`]);
  };

  for (const [n, c] of Object.entries(t.color)) add("Colour", n, `${colorText(c.light)} / ${colorText(c.dark)}`, c.usage, ["RCColor", n], ["RcColors", n, `RcTheme.colors.${n}`]);
  for (const [n, s] of Object.entries(t.typography.styles)) {
    const size = s.fluid ? `${s.fluid.min} to ${s.fluid.max}` : num(s.size);
    add("Type", n, `${fonts.families[s.font].family} ${size}`, s.usage, ["RCType", n, `.rcTextStyle(RCType.${n}${s.fluid ? "(screenHeight: height)" : ""})`], ["RcTypography", n, `RcTheme.type.${n}`]);
  }
  for (const s of t.spacing.steps) add("Space and size", `s${s}`, String(s), "Spacing step.", ["RCSpacing", `s${s}`], ["RcSpacing", `s${s}`]);
  for (const [n, v] of Object.entries(t.spacing.named)) add("Space and size", n, num(v.value), v.usage, ["RCSpacing", n], ["RcSpacing", n]);
  for (const [n, v] of Object.entries(t.size)) add("Space and size", n, "value" in v ? num(v.value) : v.ios === v.android ? num(v.ios) : `${v.ios} / ${v.android}`, v.usage, ["RCSize", n], ["RcSize", n]);
  for (const [n, v] of Object.entries(t.radius)) add("Shape and depth", `radius ${n}`, n === "full" ? "full" : num(v.value), v.usage, ["RCRadius", n], ["RcRadius", n]);
  for (const [n, v] of Object.entries(t.stroke)) add("Shape and depth", `stroke ${n}`, num(v.value), v.usage, ["RCStroke", n], ["RcStroke", n]);
  for (const [n, v] of Object.entries(t.elevation)) add("Shape and depth", `shadow ${n}`, `y ${v.y}, blur ${v.blur}`, v.usage, ["RCShadow", n, `.rcShadow(.${n})`], ["RcShadows", n]);
  for (const [n, v] of Object.entries(t.opacity)) add("Shape and depth", `opacity ${n}`, num(v.value), v.usage, ["RCOpacity", n], ["RcOpacity", n]);
  for (const [n, v] of Object.entries(t.layer)) add("Shape and depth", `layer ${n}`, num(v.value), v.usage, ["RCLayer", n], ["RcLayer", n]);
  for (const [n, v] of Object.entries(t.motion.tokens)) add("Motion and touch", n, `${v.ms} ms, ${v.curve}`, v.usage, ["RCMotion", n, `RCMotion.${n}.animation(reduceMotion: reduce)`], ["RcMotion", n, `RcMotion.${n}.spec(RcTheme.reduceMotion)`]);
  for (const [n, v] of Object.entries(t.motion.curves)) add("Motion and touch", `curve ${n}`, v.bezier.join(", "), v.usage, ["RCCurve", n], ["RcEasing", n]);
  for (const [n, v] of Object.entries(t.haptics)) add("Motion and touch", `haptic ${n}`, v.ios, v.usage, ["RCHaptic", n, `RCHaptic.${n}.feedback`], ["RcHaptic", pascal(n), `rcHaptics().perform(RcHaptic.${pascal(n)})`]);
  for (const [n, v] of Object.entries(t.board.themes)) add("Board", `theme ${n}`, v.label, v.usage, ["RCBoardThemeID", n, `RCBoardThemeID.${n}.theme`], ["RcBoardTheme", pascal(n)]);
  for (const [n, v] of Object.entries(t.board.colors)) add("Board", n, v.light === v.dark ? colorText(v.light) : `${colorText(v.light)} / ${colorText(v.dark)}`, v.usage, ["RCBoardTokens", n], ["RcBoardTokens", n]);
  for (const [n, v] of Object.entries(t.board.geometry)) add("Board", n, "value" in v ? num(v.value) : `${num(v.fraction * 100)} % of the board, ${v.min} to ${v.max}`, v.usage, ["RCBoardTokens", n], ["RcBoardTokens", n]);
  for (const [n, v] of Object.entries(t.board.highlights)) add("Board", `highlight ${n}`, `${colorText(v.light)} / ${colorText(v.dark)}`, v.usage, ["RCHighlight", n, `RCHighlight.${n}.value`], ["RcHighlight", pascal(n), `RcHighlight.${pascal(n)}.color`]);
  for (const [n, v] of Object.entries(t.board.arrows.lines)) add("Board", `arrow ${n}`, colorText(v), `Engine line ${n.slice(2)}.`, ["RCArrowColor", n, `RCArrowColor.${n}.value`], ["RcArrowColor", pascal(n), `RcArrowColor.${pascal(n)}.color`]);
  for (const [n, v] of Object.entries(t.board.badges)) add("Board", `grade ${n}`, v.label, v.usage, ["RCMoveGrade", n, `RCMoveGrade.${n}.image`], ["RcMoveGrade", pascal(n), `RcMoveGrade.${pascal(n)}.badge`]);
  for (const [n, v] of Object.entries(t.board.endBadges)) add("Board", `end ${n}`, v.label, v.usage, ["RCEndBadge", n, `RCEndBadge.${n}.image(onWhiteKing: true)`], ["RcEndBadge", pascal(n), `RcEndBadge.${pascal(n)}.res(onWhiteKing = true)`]);
  for (const p of PIECES) add("Board", `piece ${p}`, `${found.piecePixels} px`, "Piece picture.", ["RCPiece", p, `RCPiece.${p}.image`], ["RcPiece", p.toUpperCase(), `RcPiece.${p.toUpperCase()}.res`]);
  for (const [n, v] of Object.entries(icons.icons)) add("Icons", n, v.file.split("/")[1]!.replace(".svg", ""), v.usage, ["RCIcon", n, `RCIcon.${n}.view(size: RCSize.iconControl)`], ["RcIcon", pascal(n), `RcIconImage(RcIcon.${pascal(n)})`]);
  for (const [n, v] of Object.entries(loadBrand().marks)) add("Pictures and sounds", `mark ${n}`, v.to ? `${v.from} to ${v.to}` : `${v.from} and larger`, v.usage, ["RCBrand", n, `RCBrand.${n}.view(size: ${v.to ? 28 : 48})`], ["RcBrand", pascal(n), `RcBrand.${pascal(n)}.res(dark)`]);
  for (const [n, v] of Object.entries(loadArt().art)) add("Pictures and sounds", `art ${n}`, `up to ${v.size}`, v.usage, ["RCArt", camel(n), `RCArt.${camel(n)}.image`], ["RcArt", pascal(n), `RcArt.${pascal(n)}.res(dark)`]);
  for (const [n, v] of Object.entries(loadSounds().sounds)) add("Pictures and sounds", `sound ${n}`, v.files.length > 1 ? `${v.files.length} takes` : "1 take", v.usage, ["RCSound", n], ["RcSound", pascal(n)]);
  return out;
}
