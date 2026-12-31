// The Mistake Bank's text for "Analyse with the Coach" (round 7 D1; staging runs 1, 4 and 5 M3: the coach called the
// model for a bank card although plan T2 says the stored text comes first, in under a second).
//
// Root cause: the coach looked only at `mistakes.texts` with `textVerifiedAt` set, which the worker writes only when a
// REVIEW_TEXT model run produced verified bank text for that game. The bank card the member had just read shows P5's
// READ-TIME texts (`explainItem` over the mistake row, lib/train/dto.server.ts `trainItemOf`), with the stored ones in
// their place only when they exist. Most mistakes (every game reviewed before FIX-3, every game whose review text fell
// back, every imported game) have no stored text, so the coach went to the model.
//
// Now the coach reads the same texts the card shows: the stored verified texts when present, else P5's read-time
// texts of the same row. The caller still re-checks every sentence with today's verifier (stored text that fails is
// never shown), and when nothing passes it answers from the move's own claims by code (lib/coach/explain.ts), so an
// explanation never needs the model.
//
// Server-only by its imports (the database).
import { Prisma } from "@repo/db";
import { parseMistakeText } from "@repo/db/json";
import { explainItem, type ExplainInput, type ExplainKind } from "@repo/chess-training/explain";
import { SentenceSplitter } from "@repo/chess-analysis/text/sentences";
import { COACH_SENTENCES_MAX } from "@repo/db/json";
import { Chess } from "chess.js";

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

/** The mistake row as the bank card reads it (MISTAKE_COLUMNS + the card's theme and kind). */
export type BankMistakeRow = {
  fen: string | null;
  setupUci: string | null;
  solution: string | null;
  playedUci: string | null;
  refuteUci: string | null;
  cpBest: number | null;
  mateBest: number | null;
  theme: string | null;
  kind: string | null;
  texts: unknown;
  textVerifiedAt: Date | string | null;
};

/** The member's mistake whose most recent occurrence is this game ply (the bank card's `lastGameRef` + `lastPly`). */
export function bankMistakeSql(userId: bigint, gameId: bigint, ply: number): Prisma.Sql {
  return Prisma.sql`
    SELECT m.fen, m."setupUci", m.solution, m."playedUci", m."refuteUci", m."cpBest", m."mateBest",
           COALESCE(c.theme, m."primaryTheme") AS theme, c.kind::text AS kind, m.texts, m."textVerifiedAt"
      FROM mistakes m
      LEFT JOIN training_cards c ON c."mistakeId" = m.id
     WHERE m."userId" = ${userId} AND m."lastGameId" = ${gameId} AND m."lastPly" = ${ply}::smallint AND m."hiddenAt" IS NULL
     LIMIT 1`;
}

const splitUci = (line: string | null | undefined): string[] => (line ?? "").trim().split(/\s+/).filter(Boolean);

function positionAfter(fen: string, uci: string | null): string {
  if (!uci) return fen;
  const chess = new Chess(fen);
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined });
  return chess.fen();
}

/**
 * The texts the bank card shows for a mistake row, in the coach's order (stored: what the game move allowed, why the
 * best move works, the context; read-time: the context, then why the best move works): the stored verified ones (P7) when present, else P5's read-time ones. Empty when the row cannot
 * be explained (a corrupt row). Pure.
 */
export function bankTextsOf(r: BankMistakeRow): { source: "stored" | "read_time"; parts: string[] } | null {
  const stored = r.textVerifiedAt ? parseMistakeText(r.texts) : null;
  if (stored) return { source: "stored", parts: [stored.wrong ?? "", stored.correct, stored.cost].filter((x) => x.trim()) };
  if (!r.fen || !r.solution || !r.playedUci) return null;
  try {
    const input: ExplainInput = {
      fen: positionAfter(r.fen, r.setupUci),
      solution: splitUci(r.solution),
      playedUci: r.playedUci,
      refuteUci: r.refuteUci,
      cpBest: r.cpBest,
      mateBest: r.mateBest,
      theme: r.theme ?? "",
      kind: (r.kind === "REVIEW_POSITION" ? "review_position" : "mistake") as ExplainKind,
    };
    const t = explainItem(input);
    // The card's context line first ("Rxf5 won a bishop here, about +2.7 for you. Qd2 let it go."), then why the best
    // move works. Not `wrongGameMove`: that is the runner's feedback to a repeated game move ("Not the move. …").
    return { source: "read_time", parts: [t.costText ?? "", t.correct].filter((x) => x.trim()) };
  } catch {
    return null;
  }
}

/** The texts split into sentences (≤ COACH_SENTENCES_MAX). */
export function bankSentences(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const sp = new SentenceSplitter();
    out.push(...sp.push(part), ...sp.flush());
  }
  // Round 8 (run 6 #15: "b3 was the move here, about +4.3 for you. Rh1+ let it go. b3 is the engine's choice here, about
  // +4.3 for you."): a sentence whose moves and numbers an earlier sentence already said is not said again.
  const said: Set<string>[] = [];
  const kept: string[] = [];
  for (const x of out.map((y) => y.trim()).filter(Boolean)) {
    const atoms = new Set([...(x.match(/(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?|[+−-]\d+\.\d|\b(?:pawn|knight|bishop|rook|queen|piece)s?\b/g) ?? [])].map((a) => a.replace(/[+#]$/, "").replace("−", "-").replace(/s$/, "")));
    // (Only a sentence that repeats a number or a piece too: "19.Rxf5 wins a whole piece." after "19.Qd2 missed Rxf5."
    // says more; "Rxf5 wins the bishop." after "Rxf5 won a bishop here, about +2.7 for you." does not.)
    if ([...atoms].some((a) => /\d\.\d|^[a-z]{4,}$/.test(a)) && said.some((s0) => [...atoms].every((a) => s0.has(a)))) continue;
    said.push(atoms);
    kept.push(x);
  }
  return kept.slice(0, COACH_SENTENCES_MAX);
}

/** The bank card's text of the member's mistake at this game ply, as sentences (empty: none, or a read error). */
export async function bankTextAt(db: Db, userId: bigint, gameId: bigint, ply: number): Promise<{ source: "stored" | "read_time" | null; sentences: string[] }> {
  try {
    const rows = await db.$queryRaw<BankMistakeRow[]>(bankMistakeSql(userId, gameId, ply));
    const row = rows[0];
    const texts = row ? bankTextsOf(row) : null;
    return texts ? { source: texts.source, sentences: bankSentences(texts.parts) } : { source: null, sentences: [] };
  } catch {
    return { source: null, sentences: [] };
  }
}
