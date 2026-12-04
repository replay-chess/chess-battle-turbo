# Coach fixtures (`fixtures/coach/`)

Chess-correctness fixtures of the AI coach (phase-07 plan §12.4), read through `fixtures/coach.ts` (G-01, browser
safe) and `fixtures/coach-corpus.ts` (the corpora, Node only).

| File | Content | Used by |
|---|---|---|
| `g01-mock.json` | G-01, the design game of the coach boards: the member's `CoachGameInput` (White, 54 plies), the design's key moments, and the four mock answers of `V3CoachSuggested` with the facts each one was given | `rules.test.ts` (every sentence passes), the mock LLM's scripts, the coach demo route |
| `golden.jsonl` | 50 positions, each a `CoachGameInput` + ply + one question + `mustMention` / `mustNotMention` | `golden.test.ts` (well-formed, facts within size, expected moves verifiable); the nightly live smoke (`scripts/coach/run-golden.ts`) |
| `adversarial.jsonl` | 243 false sentences (every rule V1–V11 at least 10 times, each with the rule it must fail) and 279 true paraphrases; the `f-s1-*` / `t-s1-*` lines are verify-3 finding S1's false claims (subject-less eval words, whole-number and unit evals, check / capture / trap / skewer / sacrifice claims, mate without a number, wrong side, engine rank, "only" moves, bare opening names, unreadable move notations) and their true controls, plus P3 template phrasings (win% points, gives (a) check, trades on, brings the), hand-written (FIX-3) | `rules.test.ts`: 100 % of the false ones fail on their rule, ≥ 98 % of the true ones pass (today: 100 %) |
| `staging.ts` | FIX-C: every false claim of the 2026-12-04 staging runs (W1–W7 of run 3, W1–W6 of run 2, B1/Q11 of run 1) as a game segment rebuilt from the quoted FEN, moves, stored evals and engine lines, the correct answers the runs quoted, and generated negatives per claim class (side, eval attribution, relations, what was played, game story, line cut, unchecked assertions); the run-3 questions for `apps/web/scripts/coach/live-check.ts`; `LIVE_CASES`: every draft sentence of the live checks judged false (`live-f*`, rejected) or true but once rejected (`live-t*`, accepted), with the board check behind each judgement | `src/verify/staging.test.ts` (100 % of the false ones rejected, 100 % of the true ones accepted), `scripts/verify-measure.ts` |
| `injection.jsonl` | 34 prompt-injection cases (24 through the question, 10 through imported metadata), each with what an injected model might write and the facts it must never reach | `injection.test.ts`; the ask pipeline's injection test with the mock's `injection_echo` fault |

## Provenance and licences

- **G-01 and CLEAN** come from the design reference (`project/v2/V3ReviewSummary.dc.html` `GAME` / `M`,
  `V3ReviewClean.dc.html` `CLEAN`, `V3CoachSuggested.dc.html` lines 102 and 130), already in this package as
  `fixtures/labels/design-mock.ts`, graded by `gradeAnalysis` exactly as the P3 review seed writes them. The design's
  evals are the board's own numbers. Two answers (the plan and the Tal answer) rest on a `play_moves` tool line,
  19.Rxf5 Bh2+ 20.Kh1 Bd6 21.Qd2 Re8 22.Raf1 (legal; chess.js 1.4.0). The what-if answer rests on the engine pre-run
  of Nd5: the reply line `f6d5 d1d2 f5g6` is Stockfish 18's (1M nodes, local build `sf18-applesilicon-c288c895`),
  the eval −3.7 is the board's (that build gives −5.0 at 1M nodes).
- **Seeded games** (10 with the member as White, 5 as Black) are the Lichess oracle games in `fixtures/oracle/`
  (Lichess game exports, CC0), the games the P3 review seed imports; evals and best moves are the ones Lichess
  published, graded by `gradeAnalysis`.
- **Puzzles (15) and endgames (10)** are Lichess puzzles from `packages/chess-fixtures/puzzles/*.json`
  (database.lichess.org puzzle database, **CC0**): the puzzle's first move is the opponent's, then either the
  solution ("What’s the best move here?") or Stockfish's best non-solution move (the member missed it: "Why was … a
  miss?"). Evals, best moves, `second` and the pass-2 line come from the local Stockfish 18 build (400k nodes per
  position, 800k on the asked one), graded by `gradeAnalysis`. Endgames cover mate in 1 and 2 (found and missed),
  promotion, underpromotion with check (LjhVE), en passant (WwZDm), pawn and rook endgames, and castling.
- **Legend positions (5)** are the FEN-start legend fixtures in `fixtures/legend/` (historical game scores, public
  domain; the member lines are the P3 fixtures'), with Stockfish 18 evals (400k nodes) graded by `gradeAnalysis`.
- **Adversarial sentences** are hand-written against those facts, plus generated ones: wrong and right severity
  words from P3's shared label corpus `packages/chess-fixtures/grades/positions.jsonl` (critique-testing X13, so the
  severity table and the label corpus cannot drift apart), out-of-tolerance numbers and true engine, label and eval
  sentences per golden entry.
- **Injection cases** are hand-written (critique-testing P7).

The generators are kept with the phase-7 build records (outside the repository, they need the local Stockfish
build): `gen-fixtures.mts`, `gen-adversarial.mts`, `gen-injection.mts`. Change a fixture only with a reviewed reason;
a false rejection is fixed by adding facts, never by loosening a rule (R-VER-03).
