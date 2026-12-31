// The daily plan (phase-05 plan §8.10, §4.2): built once on the first hub read of a training day and frozen in
// `training_days.plan` (`DailyPlanV1`, `@repo/db/json`), so it never reshuffles during the day. Pure: the service
// passes the rows; nothing here reads the clock or the database. Browser-safe, but only the server builds plans.
import type { PlanStepKind } from "@repo/contracts/http/train";
import { DEFAULT_FOCUS_THEME, IMPORT_HREF, PLAN_BANK_HREF, PLAN_PUZZLE_COUNT } from "./constants";
import { estimateMinutes, minutesLabel, monthDayLabel, playedAtLabel, plural } from "./labels";
import { themeBit, themeInfo, themeNoun } from "./themes";
import { localDate } from "./tz";
import { WEAKNESS_VOICE_REASON, type WeaknessVoice } from "./weakness/voice";

export type PlanBasis = "bank" | "games20" | "new";
/** The step kinds (`@repo/contracts/http/train` `PlanStepKind`, the one source). */
export type { PlanStepKind };

/** One frozen step (`DailyPlanV1.steps[i]`). */
export interface DailyPlanStep {
  kind: PlanStepKind;
  /** Bank step: the frozen card keys (≤ 10). */
  cardKeys?: string[];
  theme?: string;
  count?: number;
  title: string;
  subtitle: string;
  estMin: number;
  href: string;
}

/** The shape of `DailyPlanV1` (`@repo/db/json` validates it before the write). */
export interface DailyPlan {
  v: 1;
  createdAt: string;
  basis: PlanBasis;
  focusTheme: string;
  steps: DailyPlanStep[];
}

/** A due BANK card for the plan, in the §8.6 queue order (`session.ts orderDueQueue`). */
export interface PlanBankCard {
  key: string;
  /** The game it last happened in (`mistakes."lastGameId"`, as a ref or id: only equality matters). */
  game: string;
  playedAt: Date;
  opponent: string;
}

export interface PlanTheme {
  key: string;
  attempts: number;
  ewma: number;
  bankCount: number;
}

/**
 * Why the focus theme was picked (the puzzle step's subtitle says it). A Weakness Profile pick carries its voice
 * (`weakness/voice.ts`, FIX-4): "Your top weakness" only for the top row of a band comparison.
 */
export type FocusSource = WeaknessVoice | "lowestMastery" | "bankCount" | "bankCommon" | "default";

export interface PlanInputs {
  now: Date;
  timeZone: string;
  /** `capState(...).dueShown`: how many bank cards the plan may freeze. */
  dueShown: number;
  /** Due BANK cards in queue order (≤ 50 rows are read). */
  bankQueue: readonly PlanBankCard[];
  /** Live BANK cards (any due date). */
  bankTotal: number;
  /** The newest analysed game, for the empty-bank step. */
  lastGame: { ref: string; opponent: string; reviewed: boolean; moments: number } | null;
  /** theme_mastery rows. */
  themes: readonly PlanTheme[];
  /** P6: the top weakness mapped to a Lichess theme. Null in P5. */
  weaknessTheme?: string | null;
  /**
   * P6 FIX-2/FIX-4: how the step may name `weaknessTheme` (`weaknessVoice`): "Your top weakness" only for the TOP row's
   * match in a band comparison (default when absent, as the P6 tests' plain calls).
   */
  weaknessVoice?: WeaknessVoice;
  puzzleRating: number;
  /** P6 switches the basis to "games20"; P5 plans from the bank. */
  basis?: PlanBasis;
  /** P8 (S13 L2): the legend lesson for step 3, resolved by the server; null or absent = no lesson step. */
  lesson?: PlanLesson | null;
}

/** The plan's legend lesson (phase-08 §4 S13 L2; `apps/web/lib/train/slots/plan-lesson.server.ts`). */
export interface PlanLesson {
  slug: string;
  /** "Morphy's Opera Game". */
  title: string;
  /** "Development beats material". */
  idea: string;
  minutes: number;
  /** `/learn/lessons/<slug>?from=plan`. */
  href: string;
}

/** The plan's bank step holds at most this many cards (frozen at the plan, served live by DAILY: FIX-6). */
export const BANK_STEP_MAX = 10;

/** A theme the shards serve (a puzzle step can only train those). */
function isPuzzleTheme(key: string): boolean {
  const kind = themeInfo(key).kind;
  return themeBit(key) !== null && kind !== "meta" && kind !== "phase";
}

/**
 * The bank's most common mistake (FIX-5 item D, D-P6-FIX5-4): the mistake pattern with the most BANK cards (a tactic,
 * mate, endgame or review heuristic; phase and meta tags are not mistakes). Home's bank line names it, and the hub's
 * puzzle step says "Most common in your bank" only for it. With no pattern in the bank, the phase most cards come from
 * (Home then says where the bank's positions come from, never calls a phase a mistake); null with an empty bank.
 */
export function bankTopPick(themes: readonly Pick<PlanTheme, "key" | "bankCount">[]): { kind: "pattern" | "phase"; key: string; n: number } | null {
  const order = (a: Pick<PlanTheme, "key" | "bankCount">, b: Pick<PlanTheme, "key" | "bankCount">) => b.bankCount - a.bankCount || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const banked = themes.filter((t) => t.bankCount > 0);
  const pattern = banked.filter((t) => { const k = themeInfo(t.key).kind; return k !== "phase" && k !== "meta"; }).sort(order)[0];
  if (pattern) return { kind: "pattern", key: pattern.key, n: pattern.bankCount };
  const phase = banked.filter((t) => themeInfo(t.key).kind === "phase").sort(order)[0];
  return phase ? { kind: "phase", key: phase.key, n: phase.bankCount } : null;
}

/**
 * The focus theme (§8.10 step 2): P6's weakness → the lowest EWMA among themes with ≥ 5 attempts → the theme with the
 * most BANK cards → `fork`. Only themes the shards serve qualify.
 */
export function focusTheme(themes: readonly PlanTheme[], weaknessTheme?: string | null, voice: WeaknessVoice = "top_weakness"): { key: string; source: FocusSource } {
  if (weaknessTheme && isPuzzleTheme(weaknessTheme)) return { key: weaknessTheme, source: voice };
  const byKey = (a: PlanTheme, b: PlanTheme) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const rated = themes.filter((t) => t.attempts >= 5 && isPuzzleTheme(t.key)).sort((a, b) => a.ewma - b.ewma || byKey(a, b));
  if (rated[0]) return { key: rated[0].key, source: "lowestMastery" };
  const banked = themes.filter((t) => t.bankCount > 0 && isPuzzleTheme(t.key)).sort((a, b) => b.bankCount - a.bankCount || byKey(a, b));
  // FIX-5 (item D): "Most common in your bank" only when it is the bank's most common mistake pattern, the one Home
  // names (`bankTopPick`); a puzzle theme behind a pattern with no puzzles (an `rc:*` heuristic) is "Common in your bank".
  if (banked[0]) {
    const top = bankTopPick(themes);
    return { key: banked[0].key, source: top?.kind === "pattern" && top.key !== banked[0].key ? "bankCommon" : "bankCount" };
  }
  return { key: DEFAULT_FOCUS_THEME, source: "default" };
}

const FOCUS_REASON: Record<FocusSource, string> = {
  ...WEAKNESS_VOICE_REASON,
  lowestMastery: "Your lowest-mastery theme",
  bankCount: "Most common in your bank",
  bankCommon: "From your bank",
  default: "Start here",
};

/** "today's game", "yesterday's game", "your Oct 27 game". */
function gameWhen(playedAt: Date, now: Date, timeZone: string): string {
  const when = playedAtLabel(playedAt, now, timeZone);
  if (when === "today" || when === "yesterday") return `${when}'s game`;
  return `your ${monthDayLabel(localDate(playedAt, timeZone))} game`;
}

function bankStep(cards: readonly PlanBankCard[], now: Date, timeZone: string): DailyPlanStep {
  const n = cards.length;
  const estMin = estimateMinutes({ bank: n });
  const games = new Set(cards.map((c) => c.game));
  const first = cards[0]!;
  if (games.size === 1) {
    return {
      kind: "bank",
      cardKeys: cards.map((c) => c.key),
      title: `Review ${plural(n, "mistake")} from ${gameWhen(first.playedAt, now, timeZone)}`,
      subtitle: `Mistake Bank · vs ${first.opponent} · ${minutesLabel(estMin)}`,
      estMin,
      href: PLAN_BANK_HREF,
    };
  }
  return {
    kind: "bank",
    cardKeys: cards.map((c) => c.key),
    title: `Review ${n} due ${n === 1 ? "mistake" : "mistakes"}`,
    subtitle: `Mistake Bank · ${games.size} games · ${minutesLabel(estMin)}`,
    estMin,
    href: PLAN_BANK_HREF,
  };
}

/** "Review your last game" for an unreviewed analysed game. */
function reviewStepFor(lastGame: NonNullable<PlanInputs["lastGame"]>): DailyPlanStep {
  const found = lastGame.moments > 0 ? `the coach found ${plural(lastGame.moments, "moment")}` : "a clean game";
  return {
    kind: "review",
    title: "Review your last game",
    subtitle: `vs ${lastGame.opponent} · ${found} · ${minutesLabel(1)}`,
    estMin: 1,
    href: `/review/${lastGame.ref}`,
  };
}

function emptyBankStep(lastGame: PlanInputs["lastGame"]): DailyPlanStep {
  if (lastGame && !lastGame.reviewed) return reviewStepFor(lastGame);
  return {
    kind: "import",
    title: "Import games",
    subtitle: `Connect Chess.com or Lichess · ${minutesLabel(1)}`,
    estMin: 1,
    href: IMPORT_HREF,
  };
}

function puzzleStep(theme: string, source: FocusSource, rating: number): DailyPlanStep {
  const estMin = estimateMinutes({ puzzles: PLAN_PUZZLE_COUNT });
  return {
    kind: "puzzles",
    theme,
    count: PLAN_PUZZLE_COUNT,
    title: `${PLAN_PUZZLE_COUNT} ${themeNoun(theme)} puzzles at your level`,
    subtitle: puzzleStepSubtitle(FOCUS_REASON[source], rating, estMin),
    estMin,
    href: puzzlesHref(theme, { n: PLAN_PUZZLE_COUNT, source: "plan" }),
  };
}

/**
 * The frozen bank step as read now (FIX-6 item 1, D-P6-FIX6-1): it says what is left to review today, `n` = the
 * bank's due count under the cap (`capState(...).dueShown`, at most BANK_STEP_MAX), the size of the session its link
 * opens (DAILY: the frozen cards first, then the rest of the due queue). Done when nothing is left (`n` = 0). Other
 * steps are returned as they are, `done` null.
 */
export function liveBankStep<S extends Pick<DailyPlanStep, "kind" | "title" | "subtitle" | "estMin">>(step: S, dueShown: number): { step: S; done: boolean | null } {
  if (step.kind !== "bank") return { step, done: null };
  const n = Math.max(0, Math.min(dueShown, BANK_STEP_MAX));
  if (n === 0) return { step, done: true };
  const estMin = estimateMinutes({ bank: n });
  return { step: { ...step, title: `Review ${n} due ${n === 1 ? "mistake" : "mistakes"}`, subtitle: `Mistake Bank · ${minutesLabel(estMin)}`, estMin }, done: false };
}

/**
 * FIX-6 (item 2, D-P6-FIX6-4): a frozen "Most common in your bank" stays only while it is true of the live bank (the
 * step's theme is still `bankTopPick`, the pattern Home names); otherwise the step says "From your bank" (its theme
 * has cards there), so the hub never contradicts Home's "most common mistake". Other reasons are kept.
 */
function bankReason(frozen: string, theme: string | undefined, themes: readonly PlanTheme[] | undefined): string {
  if (!themes || !theme || (frozen !== FOCUS_REASON.bankCount && frozen !== FOCUS_REASON.bankCommon && frozen !== "Common in your bank")) return frozen;
  return bankTopPick(themes)?.key === theme ? FOCUS_REASON.bankCount : FOCUS_REASON.bankCommon;
}

/** "Your top weakness · rating 1512 · ~4 min". */
function puzzleStepSubtitle(reason: string, rating: number, estMin: number): string {
  return `${reason} · rating ${Math.round(rating)} · ${minutesLabel(estMin)}`;
}

const PUZZLE_SUBTITLE = /^(.+) · rating -?\d+ · (~\d+ min)$/;

/**
 * The frozen puzzle step as read now (FIX-4 item 8, D-P6-FIX4-6): the plan keeps its theme, count and done rule for the
 * day, but the subtitle's rating is the member's live puzzle rating, and its reason follows the live Weakness Profile
 * when the step's theme is still the profile's pick (`reason`), so a plan frozen at 2200 never reads "rating 2200" at
 * 1771 and never keeps "Your top weakness" after the profile stopped ranking it. Other steps are returned as they are.
 */
export function livePuzzleStep<S extends Pick<DailyPlanStep, "kind" | "theme" | "subtitle">>(
  step: S,
  live: { rating: number; reason?: { theme: string; source: FocusSource } | null; themes?: readonly PlanTheme[] },
): S {
  if (step.kind !== "puzzles") return step;
  const m = PUZZLE_SUBTITLE.exec(step.subtitle);
  if (!m) return step;
  const reason = live.reason && live.reason.theme === step.theme ? FOCUS_REASON[live.reason.source] : bankReason(m[1]!, step.theme, live.themes);
  return { ...step, subtitle: `${reason} · rating ${Math.round(live.rating)} · ${m[2]}`.slice(0, 80) };
}

/** `/train/puzzles?theme=fork&n=3&source=plan`. */
export function puzzlesHref(theme: string, o: { n?: number; source: string }): string {
  const q = new URLSearchParams({ theme });
  if (o.n !== undefined) q.set("n", String(o.n));
  q.set("source", o.source);
  return `/train/puzzles?${q.toString()}`;
}

const STEP_LINE_MAX = 80;

/** "Legend lesson: Morphy's Opera Game" over "Development beats material · ~4 min" (the idea cut to fit 80). */
export function lessonStep(l: PlanLesson): DailyPlanStep {
  const estMin = Math.min(60, Math.max(1, Math.round(l.minutes)));
  const tail = ` · ${minutesLabel(estMin)}`;
  const room = STEP_LINE_MAX - tail.length;
  const idea = l.idea.length <= room ? l.idea : `${l.idea.slice(0, room - 1).trimEnd()}…`;
  const title = `Legend lesson: ${l.title}`;
  return {
    kind: "lesson",
    title: title.length <= STEP_LINE_MAX ? title : `${title.slice(0, STEP_LINE_MAX - 1).trimEnd()}…`,
    subtitle: `${idea}${tail}`,
    estMin,
    href: l.href,
  };
}

/**
 * Today's plan (§8.10): (1) up to `dueShown` (≤ 10) bank cards from the queue, keys frozen — or, with an empty bank,
 * "Review your last game" / "Import games"; (2) 3 puzzles on the focus theme; (3) P8's legend lesson when the server
 * resolved one (`lesson`).
 * A bank with cards but nothing due gets no bank step.
 */
export function buildDailyPlan(i: PlanInputs): DailyPlan {
  const steps: DailyPlanStep[] = [];
  const n = Math.min(i.dueShown, i.bankQueue.length, BANK_STEP_MAX);
  if (n > 0) steps.push(bankStep(i.bankQueue.slice(0, n), i.now, i.timeZone));
  else if (i.bankTotal === 0) steps.push(emptyBankStep(i.lastGame));
  const focus = focusTheme(i.themes, i.weaknessTheme, i.weaknessVoice ?? "top_weakness");
  steps.push(puzzleStep(focus.key, focus.source, i.puzzleRating));
  if (i.lesson) steps.push(lessonStep(i.lesson));
  return {
    v: 1,
    createdAt: i.now.toISOString(),
    basis: i.basis ?? (i.bankTotal > 0 ? "bank" : "new"),
    focusTheme: focus.key,
    steps,
  };
}

// ── Reading a frozen plan ──────────────────────────────────────────────────────────────────────────────────────

export type PlanStepStatus = "due" | "next" | "done";

/** Bit i of `planDone` = step i done. */
export function isStepDone(planDone: number, i: number): boolean {
  return ((planDone >>> i) & 1) === 1;
}

/** Number of done steps (popcount over the plan's steps). */
export function planDoneCount(planDone: number, steps: number): number {
  let n = 0;
  for (let i = 0; i < steps; i++) if (isStepDone(planDone, i)) n += 1;
  return n;
}

/** Step tags: the first open step is "due" (Due now), later open steps "next" (Step 2), the rest "done". */
export function planStepStatuses(steps: number, planDone: number): PlanStepStatus[] {
  let dueGiven = false;
  return Array.from({ length: steps }, (_, i) => {
    if (isStepDone(planDone, i)) return "done";
    if (!dueGiven) {
      dueGiven = true;
      return "due";
    }
    return "next";
  });
}

/** Σ estMin of the steps (the header's "6 minutes planned"); `openOnly` sums the steps not done yet. */
export function planMinutes(plan: Pick<DailyPlan, "steps">, planDone = 0, openOnly = false): number {
  return plan.steps.reduce((sum, s, i) => sum + (openOnly && isStepDone(planDone, i) ? 0 : s.estMin), 0);
}

/** "Thursday · 6 minutes planned". */
export function planHeader(weekday: string, minutes: number): string {
  return `${weekday} · ${plural(minutes, "minute")} planned`;
}

const titleCase = (s: string) => s.replace(/(^|\s)(\S)/g, (_, sp: string, c: string) => sp + c.toUpperCase());

/** "Keep Going: Fork Puzzles" (the caught-up CTA on the focus theme). */
export function keepGoingLabel(theme: string): string {
  return `Keep Going: ${titleCase(themeNoun(theme))} Puzzles`;
}

/** The plan CTA: start, continue (remaining minutes) or keep going once every step is done. */
export function planCta(plan: Pick<DailyPlan, "steps" | "focusTheme">, planDone: number): { kind: "start" | "continue" | "keep_going"; label: string } {
  const done = planDoneCount(planDone, plan.steps.length);
  if (done >= plan.steps.length) return { kind: "keep_going", label: keepGoingLabel(plan.focusTheme) };
  if (done === 0) return { kind: "start", label: `Start Today's Plan · ${minutesLabel(planMinutes(plan))}` };
  return { kind: "continue", label: `Continue Today's Plan · ${minutesLabel(planMinutes(plan, planDone, true))}` };
}

/**
 * "Built from your Mistake Bank. Daily cap: 10 reviews." (P6: "Built from your last 20 games."). An empty bank (basis
 * `new`: the plan is the last game's review or an import, and puzzles) is not "from your Mistake Bank".
 */
export function planFootnote(basis: PlanBasis, cap: number): string {
  const from = basis === "games20" ? "your last 20 games" : basis === "new" ? "your games and puzzles" : "your Mistake Bank";
  return `Built from ${from}. Daily cap: ${plural(cap, "review")}.`;
}

/** What happened today, for the step-completion rules. */
export interface PlanProgress {
  /** Card keys with a graded attempt today. */
  gradedKeys: ReadonlySet<string>;
  /** Graded PUZZLE attempts today, per theme. */
  puzzlesByTheme: ReadonlyMap<string, number>;
  /** The review step's game has been reviewed. */
  reviewDone?: boolean;
  /** An import is connected (the import step). */
  importDone?: boolean;
}

/** The game ref of a frozen "Review your last game" step (its href), else null. */
export function reviewStepRef(step: Pick<DailyPlanStep, "kind" | "href">): string | null {
  if (step.kind !== "review") return null;
  const m = /^\/review\/([^/?#]+)/.exec(step.href);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** What the empty-bank steps read live on every hub read. */
export interface EmptyStepsLive {
  /** The frozen review step's game side has been reviewed (player_reviews."completedAt"). */
  frozenReviewed: boolean;
  /** The newest analysed game now (the same pick as when the plan was built). */
  lastGame: PlanInputs["lastGame"];
  /** The member has a linked Chess.com or Lichess account. */
  importConnected: boolean;
}

/**
 * The empty-bank steps at read time (browser pass D3). The plan stays frozen (same steps, same order, same bits), but
 * "Review your last game" means the member's last game: it is done once the frozen game or the newest analysed game
 * has been reviewed, and while open it links the newest analysed game (the one Home's Continue card opens) when a newer
 * one arrived after the plan was built. "Import games" is done once an account is linked. Other steps are unchanged.
 */
export function liveEmptySteps(plan: Pick<DailyPlan, "steps">, live: EmptyStepsLive): { steps: DailyPlanStep[]; bits: number } {
  let bits = 0;
  const steps = plan.steps.map((s, i) => {
    if (s.kind === "review") {
      const frozenRef = reviewStepRef(s);
      const last = live.lastGame;
      const done = live.frozenReviewed || (last !== null && last.reviewed);
      if (done) {
        bits |= 1 << i;
        return s;
      }
      return last && last.ref !== frozenRef ? { ...reviewStepFor(last), estMin: s.estMin } : s;
    }
    if (s.kind === "import" && live.importConnected) bits |= 1 << i;
    return s;
  });
  return { steps, bits };
}

/**
 * The `planDone` bits the progress earns (§8.10): the bank step when every frozen key has a graded attempt today, the
 * puzzle step when at least `count` graded PUZZLE attempts today are on its theme. Only the frozen plan is read, so
 * later due changes never move a step.
 */
export function planDoneBits(plan: Pick<DailyPlan, "steps">, p: PlanProgress): number {
  let bits = 0;
  plan.steps.forEach((s, i) => {
    let done = false;
    if (s.kind === "bank") done = (s.cardKeys ?? []).length > 0 && (s.cardKeys ?? []).every((k) => p.gradedKeys.has(k));
    else if (s.kind === "puzzles") done = (p.puzzlesByTheme.get(s.theme ?? "") ?? 0) >= (s.count ?? PLAN_PUZZLE_COUNT);
    else if (s.kind === "review") done = p.reviewDone === true;
    else if (s.kind === "import") done = p.importDone === true;
    if (done) bits |= 1 << i;
  });
  return bits;
}
