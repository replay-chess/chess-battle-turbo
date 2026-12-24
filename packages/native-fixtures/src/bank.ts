// The member's Mistake Bank: the cards the server's extraction makes from the graded games, then a month of daily
// training simulated with the server's scheduler (FSRS), so due dates, mastery, streak and statistics belong together.
import { buildBankPlan, type MistakeRow } from "@repo/chess-training/extract";
import { newCardRow, scheduleCard, type CardRow, type SchedulePrefs } from "@repo/chess-training/fsrs";
import type { GradeKey } from "@repo/chess-training/grade";
import { mulberry32 } from "@repo/chess-training/session";
import { graded } from "./grade";
import { LIBRARY, type LibGame } from "./library";
import { DAY_START_HOUR, hours, minutes, NOW, NOW_MS, refOf, TZ } from "./util";

export type BankCard = {
  key: string;
  game: LibGame;
  /** Ply offset in the game. */
  ply: number;
  mistake: MistakeRow;
  row: CardRow;
  due: Date;
  mastery: number;
  createdAt: Date;
};

export type Attempt = { at: Date; day: string; card: BankCard; grade: GradeKey; firstTry: boolean };

export const PREFS: SchedulePrefs = { timeZone: TZ, releaseHour: 8, dayStartHour: DAY_START_HOUR };
export const CAP = 10;
export const NEW_PER_DAY = 5;
/** The member joined on 28 November; older imported games were graded that day. */
export const JOINED = new Date("2026-11-28T10:04:00.000Z");
/** Evenings without training: two in a row end the first streak (17 days), the current one started on 19 December. */
const SKIPPED = new Set(["2026-12-10", "2026-12-17", "2026-12-18"]);

const cards: BankCard[] = [];
for (const g of LIBRARY) {
  if (g.status !== "done") continue;
  const { raw, result, content } = graded(g);
  const played = Date.parse(g.playedAt);
  const createdAt = new Date(Math.max(played + minutes(g.source === "replay" ? 4 : 95), JOINED.getTime() + minutes(30)));
  const plan = await buildBankPlan(
    {
      gameId: g.key,
      startPly: g.pool.startPly,
      replay: g.replay,
      evals: raw.evals,
      second: raw.second,
      best: raw.best,
      judgements: result.judgements,
      lines: result.lines,
      division: result.division,
      moments: { [g.you]: content.moments.map((m) => m.ply) },
      members: [
        {
          color: g.you,
          userId: "1",
          userRef: "member",
          training: { timeZone: TZ, dayStartHour: DAY_START_HOUR, releaseHour: 8, bankDailyCap: CAP, newPerDay: NEW_PER_DAY, endedAtMs: played, opponentName: g.opponent.name.slice(0, 40) },
        },
      ],
      completedAtMs: played,
      timeClass: g.timeClass.toUpperCase(),
      ecoCode: g.opening?.eco ?? null,
      colorUnknown: false,
      moveClocksMs: g.timed ? g.pool.clocks : [],
      initialTimeSeconds: g.timed ? g.pool.initialSec : null,
      now: createdAt,
    },
    { search: null, reply: null, newRef: (ms) => refOf(`mistake:${g.key}:${ms}`) },
    { source: "live", clockMs: () => NOW_MS },
  );
  for (const c of plan.cards) {
    const mistake = plan.mistakes.find((m) => m.epdHash === c.epdHash);
    if (!mistake || cards.some((x) => x.key === c.itemKey)) continue;
    // The member takes hopeless positions out of the bank ("Remove from bank"), and a move that was already best.
    if ((mistake.cpBest ?? 0) < -150 || mistake.solution === mistake.playedUci) continue;
    const due = new Date(c.due.endsWith("Z") ? c.due : `${c.due.replace(" ", "T")}Z`);
    cards.push({ key: c.itemKey, game: g, ply: mistake.lastPly, mistake, row: { ...newCardRow(due), fuzzKey: c.itemKey }, due, mastery: 0, createdAt });
  }
}
cards.sort((a, b) => a.due.getTime() - b.due.getTime() || (a.key < b.key ? -1 : 1));

export const ATTEMPTS: Attempt[] = [];
const random = mulberry32(1224);

/** 19:00 on every training evening until yesterday: reviews first, then new cards, under the daily cap. */
for (let t = Date.parse("2026-11-29T19:00:00Z"); t < NOW_MS; t += hours(24)) {
  const day = new Date(t).toISOString().slice(0, 10);
  if (SKIPPED.has(day)) continue;
  const now = new Date(t);
  const due = cards.filter((c) => c.due <= now && c.createdAt <= now);
  const reviews = due.filter((c) => c.row.state !== "NEW").slice(0, CAP);
  const fresh = due.filter((c) => c.row.state === "NEW").slice(0, Math.min(NEW_PER_DAY, CAP - reviews.length));
  [...reviews, ...fresh].forEach((card, i) => {
    const r = random();
    const first = card.row.state === "NEW";
    const grade: GradeKey = first ? (r < 0.22 ? "hard" : r < 0.85 ? "good" : "easy") : r < 0.08 ? "again" : r < 0.24 ? "hard" : r < 0.86 ? "good" : "easy";
    const at = new Date(t + minutes(i * 0.8));
    grade_(card, grade, at);
    ATTEMPTS.push({ at, day, card, grade, firstTry: grade === "good" || grade === "easy" });
    // An "again" card comes back in the same session and is then known.
    if (grade === "again") grade_(card, "good", new Date(at.getTime() + minutes(11)));
  });
}

function grade_(card: BankCard, grade: GradeKey, at: Date): void {
  const next = scheduleCard(card.row, grade, at, PREFS);
  card.row = { ...next.card, fuzzKey: card.key };
  card.due = next.card.due;
  card.mastery = next.mastery;
}

export const CARDS: readonly BankCard[] = cards;
export const cardsOfGame = (g: LibGame): BankCard[] => cards.filter((c) => c.game.key === g.key).sort((a, b) => a.ply - b.ply);
export const dueCards = (now = NOW): BankCard[] => cards.filter((c) => c.due <= now);
