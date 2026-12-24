/** Kotlin for Jetpack Compose. minSdk 26. Needs `namespace = "tech.playchess.replaychess.core.designsystem"` for R. */
import { badgeAsset, endBadgeFiles } from "../badges";
import { loadArt, loadSounds, PIECES, under, type Found } from "../assets";
import { argbHex, parseToken } from "../color";
import type { Fonts } from "../fonts";
import { brandAsset, type Brand } from "../brand";
import { assetName, WEIGHT_NAMES, WEIGHTS, type IconMap } from "../icons";
import { KOTLIN_PACKAGE } from "../paths";
import type { Tokens, TypeStyle } from "../tokens";
import { HEADER, lines, num, pascal, quote, XML_HEADER } from "./common";

const file = (imports: string[], ...body: (string | string[])[]) =>
  `${lines(`// ${HEADER}`, `package ${KOTLIN_PACKAGE}.generated`, "", [...new Set(imports)].sort().map((i) => `import ${i}`), "", ...body)}\n`;
const doc = (usage: string, indent = "    ") => `${indent}/** ${usage.replaceAll("*/", "* /")} */`;
const color = (token: string) => `Color(0x${argbHex(parseToken(token))})`;
const float = (n: number) => `${num(n)}f`;
const dp = (n: number) => (Number.isInteger(n) ? `${n}.dp` : `${num(n)}f.dp`);

const COLOR = "androidx.compose.ui.graphics.Color";
const IMMUTABLE = "androidx.compose.runtime.Immutable";
const LOCAL = "androidx.compose.runtime.staticCompositionLocalOf";
const DP = ["androidx.compose.ui.unit.Dp", "androidx.compose.ui.unit.dp"];

export function kotlinColors(t: Tokens): string {
  const all = Object.entries(t.color);
  const make = (name: string, usage: string, dark: boolean) => [
    `/** ${usage} */`,
    `val ${name}: RcColors = RcColors(`,
    `    isDark = ${dark},`,
    "    isHighContrast = false,",
    all.map(([n, c]) => `    ${n} = ${color(dark ? c.dark : c.light)},`),
    ")",
    "",
  ].flat();
  const high = (name: string, base: string, dark: boolean) => [
    `/** ${base} with increased contrast. */`,
    `val ${name}: RcColors = ${base}.copy(`,
    "    isHighContrast = true,",
    all.flatMap(([n, c]) => {
      const v = dark ? c.darkHighContrast : c.lightHighContrast;
      return v ? [`    ${n} = ${color(v)},`] : [];
    }),
    ")",
    "",
  ].flat();
  return file(
    [IMMUTABLE, LOCAL, COLOR, "androidx.compose.ui.geometry.Offset", "androidx.compose.ui.graphics.Brush"],
    "/** The palette. Read it through [LocalRcColors]. */",
    "@Immutable",
    "data class RcColors(",
    "    val isDark: Boolean,",
    "    val isHighContrast: Boolean,",
    all.flatMap(([n, c]) => [doc(c.usage), `    val ${n}: Color,`]),
    ") {",
    "    /** Every colour with its name, for a gallery screen and for tests. */",
    "    fun all(): List<Pair<String, Color>> = listOf(",
    all.map(([n]) => `        ${quote(n)} to ${n},`),
    "    )",
    "}",
    "",
    make("RcLightColors", "Light theme.", false),
    make("RcDarkColors", "Dark theme: true black.", true),
    high("RcLightHighContrastColors", "RcLightColors", false),
    high("RcDarkHighContrastColors", "RcDarkColors", true),
    "/** [highContrast]: the system contrast setting (UiModeManager.getContrast, API 34) or high contrast text. */",
    "fun rcColors(dark: Boolean, highContrast: Boolean = false): RcColors = when {",
    "    dark && highContrast -> RcDarkHighContrastColors",
    "    dark -> RcDarkColors",
    "    highContrast -> RcLightHighContrastColors",
    "    else -> RcLightColors",
    "}",
    "",
    "val LocalRcColors = staticCompositionLocalOf { RcLightColors }",
    "",
    `/** Avatar backgrounds. ${t.avatar.usage} */`,
    "object RcAvatar {",
    "    val gradients: List<Pair<Color, Color>> = listOf(",
    t.avatar.gradients.map(([a, b]) => `        ${color(a)} to ${color(b)},`),
    "    )",
    "",
    "    /** Same pick as the web: FNV-1a 32-bit over UTF-16 code units. */",
    "    fun gradientIndex(seed: String): Int {",
    "        var hash = 0x811C9DC5u",
    "        for (unit in seed) hash = (hash xor unit.code.toUInt()) * 0x01000193u",
    "        return (hash % gradients.size.toUInt()).toInt()",
    "    }",
    "",
    "    fun gradient(seed: String): Brush {",
    "        val (from, to) = gradients[gradientIndex(seed)]",
    "        return Brush.linearGradient(listOf(from, to), start = Offset.Zero, end = Offset.Infinite)",
    "    }",
    "",
    "    /** Serif size in sp of the initials for an avatar size in dp. */",
    "    fun initialsSize(avatarDp: Int): Int = when {",
    Object.entries(t.avatar.initialSizes)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([size, text], i, l) => (i === l.length - 1 ? `        else -> ${text}` : `        avatarDp <= ${size} -> ${text}`)),
    "    }",
    "}",
  );
}

const WEIGHT: Record<number, string> = { 400: "FontWeight.Normal", 500: "FontWeight.Medium", 600: "FontWeight.SemiBold", 700: "FontWeight.Bold" };

export function kotlinTypography(t: Tokens, fonts: Fonts): string {
  const rules = t.typography.rules;
  const styles = Object.entries(t.typography.styles);
  const familyName = { sans: "RcSans", mono: "RcMono", serif: "RcSerif" };
  const size = (s: TypeStyle) => (s.fluid ? `fluidSize(screenHeightDp, ${float(s.fluid.min)}, ${float(s.fluid.ofHeight)}, ${float(s.fluid.max)})` : float(s.size));
  const call = (s: TypeStyle) => {
    const parts = [familyName[s.font], WEIGHT[s.weight]!, size(s), float(s.line)];
    if (s.tracking) parts.push(`tracking = ${float(s.tracking)}`);
    if (s.tabular) parts.push("tabular = true");
    return `rcStyle(${parts.join(", ")})`;
  };
  const when = (test: (s: TypeStyle) => boolean | undefined) => styles.filter(([, s]) => test(s)).map(([n]) => pascal(n)).join(", ");
  return file(
    [
      IMMUTABLE,
      LOCAL,
      "androidx.compose.ui.text.PlatformTextStyle",
      "androidx.compose.ui.text.TextStyle",
      "androidx.compose.ui.text.font.Font",
      "androidx.compose.ui.text.font.FontFamily",
      "androidx.compose.ui.text.font.FontStyle",
      "androidx.compose.ui.text.font.FontSynthesis",
      "androidx.compose.ui.text.font.FontWeight",
      "androidx.compose.ui.text.style.LineHeightStyle",
      "androidx.compose.ui.unit.em",
      "androidx.compose.ui.unit.sp",
      `${KOTLIN_PACKAGE}.R`,
    ],
    Object.entries(fonts.families).flatMap(([role, f]) => [
      `/** ${f.family}. */`,
      `val ${familyName[role as keyof typeof familyName]}: FontFamily = FontFamily(`,
      ...f.faces.map((x) => `    Font(R.font.${x.android}, ${WEIGHT[x.weight]}${x.italic ? ", FontStyle.Italic" : ""}),`),
      ")",
      "",
    ]),
    `/** Fixed chrome (tab bar, control bar, player bars, clocks, tags) grows to this font scale and no further. */`,
    `const val RC_CHROME_MAX_FONT_SCALE: Float = ${float(rules.chromeMaxScale)}`,
    "",
    `/** The type scale. ${rules.usage} */`,
    "@Immutable",
    "data class RcTypography(",
    styles.flatMap(([n, s]) => [doc(s.usage), `    val ${n}: TextStyle,`]),
    ") {",
    "    fun style(role: RcTextRole): TextStyle = when (role) {",
    styles.map(([n]) => `        RcTextRole.${pascal(n)} -> ${n}`),
    "    }",
    "}",
    "",
    "/** Names of the styles, with what a [TextStyle] cannot say. */",
    "enum class RcTextRole {",
    styles.map(([n]) => `    ${pascal(n)},`),
    "    ;",
    "",
    "    /** Show the text in capitals. Never type capitals into strings. */",
    "    val uppercase: Boolean",
    `        get() = when (this) {`,
    `            ${when((s) => s.uppercase)} -> true`,
    "            else -> false",
    "        }",
    "",
    "    /** Fixed chrome: limit the font scale to [RC_CHROME_MAX_FONT_SCALE]. */",
    "    val capped: Boolean",
    `        get() = when (this) {`,
    `            ${when((s) => s.capped)} -> true`,
    "            else -> false",
    "        }",
    "}",
    "",
    "/** The type scale for a screen height: only `title` and `heading` follow it. */",
    `fun rcTypography(screenHeightDp: Float = ${float(rules.referenceHeight)}): RcTypography = RcTypography(`,
    styles.map(([n, s]) => `    ${n} = ${call(s)},`),
    ")",
    "",
    "val LocalRcTypography = staticCompositionLocalOf { rcTypography() }",
    "",
    "private fun fluidSize(screenHeightDp: Float, min: Float, ofHeight: Float, max: Float): Float =",
    "    (screenHeightDp * ofHeight).coerceIn(min, max)",
    "",
    "/** Sizes in sp; line height and tracking in em, so they follow the font scale. No synthetic bold: the serif has one weight. */",
    "private fun rcStyle(",
    "    family: FontFamily,",
    "    weight: FontWeight,",
    "    size: Float,",
    "    line: Float,",
    "    tracking: Float = 0f,",
    "    tabular: Boolean = false,",
    "): TextStyle = TextStyle(",
    "    fontFamily = family,",
    "    fontWeight = weight,",
    "    fontSynthesis = FontSynthesis.None,",
    "    fontSize = size.sp,",
    "    lineHeight = line.em,",
    "    letterSpacing = tracking.em,",
    '    fontFeatureSettings = if (tabular) "tnum" else null,',
    "    platformStyle = PlatformTextStyle(includeFontPadding = false),",
    "    lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),",
    ")",
  );
}

export function kotlinMetrics(t: Tokens): string {
  const dps = (g: Record<string, { value: number; usage: string }>) => Object.entries(g).flatMap(([n, v]) => [doc(v.usage), `    val ${n}: Dp = ${dp(v.value)}`]);
  return file(
    [IMMUTABLE, COLOR, ...DP],
    "/** Spacing. */",
    "object RcSpacing {",
    t.spacing.steps.map((s) => `    val s${s}: Dp = ${s}.dp`),
    "",
    dps(t.spacing.named),
    "}",
    "",
    "/** Corner radii. The app is square: use RectangleShape, and CircleShape for the round items. */",
    "object RcRadius {",
    dps(t.radius),
    "}",
    "",
    "/** Line widths. */",
    "object RcStroke {",
    dps(t.stroke),
    "}",
    "",
    "/** Opacities. */",
    "object RcOpacity {",
    Object.entries(t.opacity).flatMap(([n, o]) => [doc(o.usage), `    const val ${n}: Float = ${float(o.value)}`]),
    "}",
    "",
    "/** Sizes. Bars and targets differ from iOS. */",
    "object RcSize {",
    Object.entries(t.size).flatMap(([n, s]) => [doc(s.usage), `    val ${n}: Dp = ${dp("value" in s ? s.value : s.android)}`]),
    "}",
    "",
    "/** z-index of the layers of a screen. */",
    "object RcLayer {",
    Object.entries(t.layer).flatMap(([n, l]) => [doc(l.usage), `    const val ${n}: Float = ${float(l.value)}`]),
    "}",
    "",
    "/**",
    " * A black drop shadow. Draw it with Modifier.dropShadow or a cached bitmap, never with elevation: its colour and offset",
    " * change with the API level. [blur] is the CSS blur, twice the standard deviation ([sigma]).",
    " */",
    "@Immutable",
    "data class RcShadow(val y: Dp, val blur: Dp, val lightAlpha: Float, val darkAlpha: Float) {",
    "    val sigma: Dp get() = blur / 2",
    "",
    "    fun color(dark: Boolean): Color = Color.Black.copy(alpha = if (dark) darkAlpha else lightAlpha)",
    "}",
    "",
    "/** Only the board and things that float have a shadow. */",
    "object RcShadows {",
    Object.entries(t.elevation).flatMap(([n, e]) => [doc(e.usage), `    val ${n}: RcShadow = RcShadow(y = ${dp(e.y)}, blur = ${dp(e.blur)}, lightAlpha = ${float(e.light)}, darkAlpha = ${float(e.dark)})`]),
    "}",
  );
}

export function kotlinMotion(t: Tokens): string {
  const m = t.motion;
  const token = (a: Tokens["motion"]["tokens"][string]) => {
    const parts = [`durationMillis = ${a.ms}`, `easing = RcEasing.${a.curve}`, `reduced = RcReducedMotion.${pascal(a.reduced)}`];
    if (a.loop) parts.push("loops = true");
    if (a.repeat) parts.push(`repeats = ${a.repeat}`);
    if (a.delayMs) parts.push(`delayMillis = ${a.delayMs}`);
    if (a.staggerMs) parts.push(`staggerMillis = ${a.staggerMs}`);
    if (a.from?.opacity !== undefined) parts.push(`fromAlpha = ${float(a.from.opacity)}`);
    if (a.from?.scale !== undefined) parts.push(`fromScale = ${float(a.from.scale)}`);
    if (a.from?.x !== undefined) parts.push(`fromX = ${dp(a.from.x)}`);
    if (a.from?.y !== undefined) parts.push(`fromY = ${a.from.y < 0 ? `(${a.from.y}).dp` : dp(a.from.y)}`);
    return `RcMotionToken(${parts.join(", ")})`;
  };
  return file(
    [
      IMMUTABLE,
      ...DP,
      "android.annotation.SuppressLint",
      "android.os.Build",
      "android.view.HapticFeedbackConstants",
      "android.view.View",
      "androidx.compose.animation.core.CubicBezierEasing",
      "androidx.compose.animation.core.Easing",
      "androidx.compose.animation.core.FiniteAnimationSpec",
      "androidx.compose.animation.core.LinearEasing",
      "androidx.compose.animation.core.snap",
      "androidx.compose.animation.core.tween",
    ],
    "/** Timing curves. */",
    "object RcEasing {",
    Object.entries(m.curves).flatMap(([n, c]) => [doc(c.usage), `    val ${n}: Easing = ${n === "linear" ? "LinearEasing" : `CubicBezierEasing(${c.bezier.map(float).join(", ")})`}`]),
    "}",
    "",
    "/** What a motion becomes when motion is reduced. */",
    "enum class RcReducedMotion {",
    "    /** Jump to the end state. */",
    "    Instant,",
    "",
    "    /** A plain opacity fade. */",
    "    Fade,",
    "",
    "    /** Draw the resting picture and never animate. */",
    "    Still,",
    "",
    "    /** Do not show it. */",
    "    Hidden,",
    "}",
    "",
    "/** The app setting `appearance.motion`. */",
    "enum class RcMotionSetting(val key: String) {",
    '    System("system"),',
    '    Reduce("reduce"),',
    '    Full("full"),',
    "    ;",
    "",
    "    /** [systemReduces]: Settings.Global.ANIMATOR_DURATION_SCALE is 0. */",
    "    fun reduces(systemReduces: Boolean): Boolean = when (this) {",
    "        System -> systemReduces",
    "        Reduce -> true",
    "        Full -> false",
    "    }",
    "}",
    "",
    "/** The `from` values are where the motion starts. It ends at alpha 1, scale 1, offset 0. */",
    "@Immutable",
    "data class RcMotionToken(",
    "    val durationMillis: Int,",
    "    val easing: Easing,",
    "    val reduced: RcReducedMotion,",
    "    val loops: Boolean = false,",
    "    /** Times the motion runs when it does not loop. */",
    "    val repeats: Int = 1,",
    "    val delayMillis: Int = 0,",
    "    /** Between two items that enter one after the other. */",
    "    val staggerMillis: Int = 0,",
    "    val fromAlpha: Float = 1f,",
    "    val fromScale: Float = 1f,",
    "    val fromX: Dp = 0.dp,",
    "    val fromY: Dp = 0.dp,",
    ") {",
    "    /**",
    "     * One run of the motion. With [reduceMotion] it jumps; only Fade tokens still animate, and the caller must then",
    "     * change the alpha only.",
    "     */",
    "    fun <T> spec(reduceMotion: Boolean): FiniteAnimationSpec<T> = when {",
    "        !reduceMotion -> tween(durationMillis, delayMillis, easing)",
    "        reduced == RcReducedMotion.Fade -> tween(RcMotion.REDUCED_FADE_MILLIS, 0, LinearEasing)",
    "        else -> snap()",
    "    }",
    "}",
    "",
    `/** Durations and curves. ${m.reducedRule} */`,
    "object RcMotion {",
    "    /** The fade that replaces a motion. */",
    `    const val REDUCED_FADE_MILLIS: Int = ${m.reducedFadeMs}`,
    "",
    Object.entries(m.tokens).flatMap(([n, a]) => [doc(a.usage), `    val ${n}: RcMotionToken = ${token(a)}`]),
    "}",
    "",
    "/** Every haptic of the app. They obey one switch in Settings and the system setting. Never in a spectated game. */",
    '@SuppressLint("InlinedApi") // The constants are plain numbers, and perform() uses the newer ones only from their API level on.',
    "enum class RcHaptic(",
    "    private val constant: Int,",
    "    private val minApi: Int = 0,",
    "    private val fallback: Int = constant,",
    "    private val times: Int = 1,",
    "    private val gapMillis: Long = 0,",
    ") {",
    Object.entries(t.haptics).flatMap(([n, h]) => {
      const parts = [`HapticFeedbackConstants.${h.android}`];
      if (h.androidMinApi) parts.push(`minApi = ${h.androidMinApi}`, `fallback = HapticFeedbackConstants.${h.androidFallback}`);
      if (h.androidRepeat) parts.push(`times = ${h.androidRepeat}`, `gapMillis = ${h.androidGapMs}`);
      return [doc(h.usage), `    ${pascal(n)}(${parts.join(", ")}),`];
    }),
    "    ;",
    "",
    "    /** Needs no permission. */",
    "    fun perform(view: View) {",
    "        val code = if (Build.VERSION.SDK_INT >= minApi) constant else fallback",
    "        view.performHapticFeedback(code)",
    "        for (i in 1 until times) view.postDelayed({ view.performHapticFeedback(code) }, gapMillis * i)",
    "    }",
    "}",
  );
}

export function kotlinBoard(t: Tokens): string {
  const b = t.board;
  const grad = (g: { edge: string; centre: string }) => `RcSquareGradient(${color(g.edge)}, ${color(g.centre)})`;
  const themed = (p: { light: string; dark: string }) => `RcThemedColor(${color(p.light)}, ${color(p.dark)})`;
  const insets = (list: Tokens["board"]["bevel"]["light"]) => `listOf(${list.map((i) => `RcInsetShadow(${float(i.x)}, ${float(i.y)}, ${float(i.blur)}, ${color(i.color)})`).join(", ")})`;
  const c = b.coordinates;
  return file(
    ["androidx.annotation.DrawableRes", IMMUTABLE, COLOR, "kotlin.math.floor", `${KOTLIN_PACKAGE}.R`],
    "/** A colour with a value for each theme. */",
    "@Immutable",
    "data class RcThemedColor(val light: Color, val dark: Color) {",
    "    fun resolve(isDark: Boolean): Color = if (isDark) dark else light",
    "}",
    "",
    "/** A size that is a share of the board width, held between two limits. All in dp. */",
    "@Immutable",
    "data class RcClamp(val min: Float, val fraction: Float, val max: Float) {",
    "    fun of(boardDp: Float): Float = (boardDp * fraction).coerceIn(min, max)",
    "}",
    "",
    `/** ${b.gradientUsage} */`,
    "@Immutable",
    "data class RcSquareGradient(val edge: Color, val centre: Color) {",
    "    val colorStops: List<Pair<Float, Color>> get() = listOf(0f to edge, 0.5f to centre, 1f to edge)",
    "}",
    "",
    `/** ${b.bevel.usage} In dp. */`,
    "@Immutable",
    "data class RcInsetShadow(val x: Float, val y: Float, val blur: Float, val color: Color)",
    "",
    "/** Shadow of a piece, in dp. [sigma] is the standard deviation of the blur (CSS drop-shadow). */",
    "@Immutable",
    "data class RcPieceShadow(val y: Float, val sigma: Float, val color: Color)",
    "",
    "/** The board themes. [key] is the value of the preference `board.theme`, [label] the name shown in Settings. */",
    "enum class RcBoardTheme(",
    "    val key: String,",
    "    val label: String,",
    "    val lightSquare: RcSquareGradient,",
    "    val darkSquare: RcSquareGradient,",
    "    val coordinateOnLight: Color,",
    "    val coordinateOnDark: Color,",
    "    val lastMoveOnLight: RcThemedColor,",
    "    val lastMoveOnDark: RcThemedColor,",
    ") {",
    Object.entries(b.themes).flatMap(([n, x]) => [
      doc(x.usage),
      `    ${pascal(n)}(`,
      `        key = ${quote(n)},`,
      `        label = ${quote(x.label)},`,
      `        lightSquare = ${grad(x.light)},`,
      `        darkSquare = ${grad(x.dark)},`,
      `        coordinateOnLight = ${color(x.coordOnLight)},`,
      `        coordinateOnDark = ${color(x.coordOnDark)},`,
      `        lastMoveOnLight = ${themed(x.lastMoveOnLight)},`,
      `        lastMoveOnDark = ${themed(x.lastMoveOnDark)},`,
      "    ),",
    ]),
    "    ;",
    "",
    "    companion object {",
    `        val Default: RcBoardTheme = ${pascal(b.defaultTheme)}`,
    "",
    "        fun fromKey(key: String?): RcBoardTheme = entries.firstOrNull { it.key == key } ?: Default",
    "    }",
    "}",
    "",
    "/** Highlight colours of explanations. */",
    "enum class RcHighlight(val key: String, val color: RcThemedColor) {",
    Object.entries(b.highlights).flatMap(([n, h]) => [doc(h.usage), `    ${pascal(n)}(${quote(n)}, ${themed(h)}),`]),
    "}",
    "",
    "/** Engine lines. Opaque: draw the shaft and the head with the opacities of [RcBoardTokens]. */",
    "enum class RcArrowColor(val key: String, val color: Color) {",
    Object.entries(b.arrows.lines).map(([n, v]) => `    ${pascal(n)}(${quote(n)}, ${color(v)}),`),
    "    ;",
    "",
    "    companion object {",
    "        /** The colour of an arrow named in a lesson: green, blue, yellow, orange, purple or red. */",
    "        fun named(name: String): RcArrowColor? = when (name) {",
    Object.entries(b.arrows.named).map(([n, line]) => `            ${quote(n)} -> ${pascal(line)}`),
    "            else -> null",
    "        }",
    "    }",
    "}",
    "",
    "/**",
    " * The twelve move grades. Never shown during a live game. [key] is what the server sends. [color] is for graph ticks, text",
    " * and arrows; the pictures have their own colours. [badge] is the picture, 0 for a grade without one: draw [glyph] in",
    " * [RcBoardTokens.badgeGlyph] on a disc of [color].",
    " */",
    "enum class RcMoveGrade(val key: String, val label: String, val color: Color, @param:DrawableRes val badge: Int, val glyph: String? = null) {",
    Object.entries(b.badges).map(([n, x]) => `    ${pascal(n)}(${quote(n)}, ${quote(x.label)}, ${color(x.color)}, ${x.file ? `R.drawable.${badgeAsset(x.file)}` : `0, ${quote(x.glyph!)}`}),`),
    "    ;",
    "",
    "    companion object {",
    "        fun fromKey(key: String?): RcMoveGrade? = entries.firstOrNull { it.key == key }",
    "    }",
    "}",
    "",
    "/** Badges on the kings when the game is over. The picture depends on the colour of the king it stands on. */",
    "enum class RcEndBadge(val label: String, @param:DrawableRes private val white: Int, @param:DrawableRes private val black: Int) {",
    Object.entries(b.endBadges).flatMap(([n, x]) => {
      const f = endBadgeFiles(x);
      return [doc(x.usage), `    ${pascal(n)}(${quote(x.label)}, R.drawable.${badgeAsset(f.white)}, R.drawable.${badgeAsset(f.black)}),`];
    }),
    "    ;",
    "",
    "    @DrawableRes",
    "    fun res(onWhiteKing: Boolean): Int = if (onWhiteKing) white else black",
    "}",
    "",
    `/** ${b.layersUsage} */`,
    "enum class RcBoardLayer {",
    b.layers.map((l) => `    ${pascal(l)},`),
    "}",
    "",
    "/** Colours and geometry of the board. Lengths in dp; shares are of a square unless the note says otherwise. */",
    "object RcBoardTokens {",
    `    val bevelLight: List<RcInsetShadow> = ${insets(b.bevel.light)}`,
    `    val bevelDark: List<RcInsetShadow> = ${insets(b.bevel.dark)}`,
    "",
    Object.entries(b.colors).flatMap(([n, x]) => [doc(x.usage), `    val ${n}: RcThemedColor = ${themed(x)}`]),
    doc("Symbol on a move grade disc."),
    `    val badgeGlyph: Color = ${color(b.badgeGlyphColor)}`,
    doc(b.checkGlow.usage),
    `    val checkGlow: List<Pair<Float, Color>> = listOf(${b.checkGlow.stops.map((s) => `${float(s.at)} to ${color(s.color)}`).join(", ")})`,
    "",
    Object.entries(b.geometry).flatMap(([n, g]) => [
      doc(g.usage),
      "value" in g ? `    const val ${n}: Float = ${float(g.value)}` : `    val ${n}: RcClamp = RcClamp(${float(g.min)}, ${float(g.fraction)}, ${float(g.max)})`,
    ]),
    "",
    doc(b.arrows.usage),
    `    const val arrowSpace: Float = ${float(b.arrows.space)}`,
    `    const val arrowShaft: Float = ${float(b.arrows.shaft)}`,
    `    const val arrowStartInset: Float = ${float(b.arrows.startInset)}`,
    `    const val arrowTipInset: Float = ${float(b.arrows.tipInset)}`,
    `    const val arrowHeadLength: Float = ${float(b.arrows.headLength)}`,
    `    const val arrowHeadHalfWidth: Float = ${float(b.arrows.headHalfWidth)}`,
    `    const val arrowShaftOpacity: Float = ${float(b.arrows.shaftOpacity)}`,
    `    const val arrowHeadOpacity: Float = ${float(b.arrows.headOpacity)}`,
    "",
    doc(`${c.usage} Geist Mono 500.`),
    `    val coordinateSize: RcClamp = RcClamp(${float(c.size.min)}, ${float(c.size.fraction)}, ${float(c.size.max)})`,
    "    /** Of the board width. */",
    `    const val coordinateInset: Float = ${float(c.inset)}`,
    `    const val coordinateOutsideRankEm: Float = ${float(c.outsideRankEm)}`,
    `    const val coordinateOutsideFileEm: Float = ${float(c.outsideFileEm)}`,
    `    const val coordinateOutsideMargin: Float = ${float(c.outsideMargin)}`,
    "",
    Object.entries(b.pieceShadows).flatMap(([n, s]) => [doc(s.usage), `    val ${n === "lifted" ? "liftedShadow" : `${n}PieceShadow`}: RcPieceShadow = RcPieceShadow(${float(s.y)}, ${float(s.sigma)}, ${color(s.color)})`]),
    "",
    "    /** Square side in whole pixels: no seams between the gradients. Centre the remainder. */",
    "    fun squareSidePx(boardWidthPx: Float): Float = floor(boardWidthPx / 8f)",
    "}",
  );
}

export function kotlinIcon(map: IconMap): string {
  const icons = Object.entries(map.icons);
  return file(
    ["androidx.annotation.DrawableRes", `${KOTLIN_PACKAGE}.R`],
    "/** Stroke widths on the 24 grid. */",
    "enum class RcIconWeight {",
    WEIGHT_NAMES.flatMap((w) => [doc(`Stroke ${WEIGHTS[w]}: ${{ light: "empty states", row: "tab bar and rows, at 20", regular: "controls, at 16 to 20", bold: "inside tags at 10 to 14, checkbox" }[w]}.`), `    ${pascal(w)},`]),
    "}",
    "",
    "/**",
    " * Icons by meaning, never by picture. Outline only. The drawables are black: tint them.",
    " * Every icon-only button needs a contentDescription that names the action.",
    " */",
    "enum class RcIcon(private val weights: List<Pair<RcIconWeight, Int>>) {",
    icons.flatMap(([n, i]) => [doc(`${i.area}. ${i.usage}`), `    ${pascal(n)}(listOf(${i.weights.map((w) => `RcIconWeight.${pascal(w)} to R.drawable.${assetName(i.file, w)}`).join(", ")})),`]),
    "    ;",
    "",
    "    /** A weight the picture does not have becomes its default weight, which is the first. */",
    "    @DrawableRes",
    "    fun res(weight: RcIconWeight? = null): Int =",
    "        (weights.firstOrNull { it.first == weight } ?: weights.first()).second",
    "}",
  );
}

export function kotlinAssets(found: Found): string {
  const art = Object.entries(loadArt().art);
  const { sounds, opponentGain } = loadSounds();
  return file(
    ["androidx.annotation.DrawableRes", ...DP, `${KOTLIN_PACKAGE}.R`],
    "/**",
    " * 3D pictures. One per screen, 48 or larger, never in a button, never during a live game. They are decoration: use a null",
    " * contentDescription. [size] is the largest size at which the picture is sharp.",
    " */",
    "enum class RcArt(val id: String, val size: Dp, @param:DrawableRes private val light: Int = 0, @param:DrawableRes private val dark: Int = 0) {",
    art.flatMap(([id, a]) => {
      const res = found.art.android.has(id) ? `, R.drawable.art_${under(id)}_light, R.drawable.art_${under(id)}_dark` : "";
      return [doc(a.usage), `    ${pascal(id)}(${quote(id)}, ${a.size}.dp${res}),`];
    }),
    "    ;",
    "",
    "    /** False until the artist delivers the picture. Hide its slot. */",
    "    val isAvailable: Boolean get() = light != 0",
    "",
    "    /** 0 when the picture is not available. */",
    "    @DrawableRes",
    "    fun res(isDark: Boolean): Int = if (isDark) dark else light",
    "}",
    "",
    "/**",
    " * Sounds. One cue per move: check, then promote, then castle, then capture, then move. [resources] holds the raw",
    " * resources that are in the app now; play variants in turn.",
    " */",
    "enum class RcSound(val resources: List<Int>) {",
    Object.entries(sounds).flatMap(([n, s]) => {
      const res = s.files.filter((f) => found.sounds.android.has(f)).map((f) => `R.raw.${under(f)}`);
      return [doc(s.usage), `    ${pascal(n)}(${res.length ? `listOf(${res.join(", ")})` : "emptyList()"}),`];
    }),
    "    ;",
    "",
    "    companion object {",
    "        /** Gain of the opponent's moves. */",
    `        const val OPPONENT_GAIN: Float = ${float(opponentGain)}`,
    "    }",
    "}",
    "",
    "/**",
    " * The twelve pieces: the owner's pictures, in drawable-nodpi. The canvas is drawn at [RcBoardTokens.pieceScale] of the square",
    " * (pieceScaleLarge, pieceScaleMini), centred. It has no shadow: draw whitePieceShadow or blackPieceShadow. On a board, scale",
    " * each picture down once per board size into a bitmap and reuse it. Never draw it larger than [MASTER_PIXELS].",
    " */",
    "enum class RcPiece(val key: String, @param:DrawableRes val res: Int) {",
    PIECES.map((p) => `    ${pascal(p)}(${quote(p)}, ${found.pieces.has(p) ? `R.drawable.piece_${p.toLowerCase()}` : "0"}),`),
    "    ;",
    "",
    "    val isWhite: Boolean get() = key[0] == 'w'",
    "",
    "    companion object {",
    "        /** Side of the pictures in pixels. */",
    `        const val MASTER_PIXELS: Int = ${found.piecePixels}`,
    "",
    "        /** From a FEN letter. */",
    "        fun fromFen(letter: Char): RcPiece? {",
    `            val key = (if (letter.isUpperCase()) "w" else "b") + letter.uppercaseChar()`,
    "            return entries.firstOrNull { it.key == key }",
    "        }",
    "    }",
    "}",
  );
}

export function kotlinBrand(b: Brand): string {
  const marks = Object.entries(b.marks);
  return file(
    ["androidx.annotation.DrawableRes", `${KOTLIN_PACKAGE}.R`],
    "/**",
    " * The ReplayChess logo: knight, ring and crossed swords, as vectors. Take the one that is made for the size. It is",
    " * decoration: the name beside it, or the button around it, has the label.",
    " *",
    " * [hasOwnColors]: it has a light and a dark picture; draw it with Image. The others are black: tint them with the text",
    " * colour, as an Icon. The splash screen uses `R.drawable.brand_splash`, which follows the system's night mode.",
    " */",
    "enum class RcBrand(@param:DrawableRes private val light: Int, @param:DrawableRes private val dark: Int = light) {",
    marks.flatMap(([n, m]) => [
      doc(`${m.usage} Size ${m.to ? `${m.from} to ${m.to}` : `${m.from} and larger`}.`),
      `    ${pascal(n)}(${typeof m.files === "string" ? `R.drawable.${brandAsset(n)}` : `R.drawable.${brandAsset(n, "light")}, R.drawable.${brandAsset(n, "dark")}`}),`,
    ]),
    "    ;",
    "",
    "    val hasOwnColors: Boolean get() = light != dark",
    "",
    "    @DrawableRes",
    "    fun res(isDark: Boolean): Int = if (isDark) dark else light",
    "}",
  );
}

/** res/values: for the splash screen, the window background, widgets and notifications. */
export function androidColors(t: Tokens, dark: boolean): string {
  const snake = (n: string) => n.replace(/([A-Z])/g, "_$1").replace(/([a-z])(\d)/g, "$1_$2").toLowerCase();
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${XML_HEADER} -->
<resources>
${Object.entries(t.color).map(([n, c]) => `    <color name="rc_${snake(n)}">#${argbHex(parseToken(dark ? c.dark : c.light))}</color>`).join("\n")}
</resources>
`;
}
