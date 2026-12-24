/*
   Tests of the engine, on the host (make test, make sanitize).

     test              every unit test
     test threads      only the tests that use several threads (for Thread Sanitizer)
     test fuzz N       N random positions of random games, plus broken and odd FENs

   The engine is compiled into this file, so the tests can also check its inner state.
*/

#include <stdio.h>

#include "../engine/rc_engine.c"
#include "mates.h"

#define START "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

/* The sanitizer builds are 10 to 20 times slower: the heavy tests take every fifth position there. */
#if defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer)
#define STEP 5
#endif
#endif
#ifndef STEP
#define STEP 1
#endif

static int checks, failures;
static const char *current = "";

#define CHECK(cond, ...) do { checks++; if (!(cond)) { failures++; printf("FAIL %s, line %d: %s: ", current, __LINE__, #cond); printf(__VA_ARGS__); printf("\n"); } } while (0)

static double ms_since(int64_t t) { return (double)(now_ns() - t) / 1e6; }

static uint64_t rng_state = UINT64_C(0x2545F4914F6CDD1D);
static uint32_t rnd(uint32_t n) { return (uint32_t)(rand64(&rng_state) >> 33) % n; }

/* ---- Rules ------------------------------------------------------------------------------------------------------ */

static void test_perft(rc_engine *e) {
    /* The positions of packages/chess-fixtures/perft/positions.json, one step deeper where that is cheap. */
    static const struct { const char *fen; uint64_t n[5]; } P[] = {
        { START, { 20, 400, 8902, 197281, 4865609 } },
        { "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", { 48, 2039, 97862, 4085603 } },
        { "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", { 14, 191, 2812, 43238, 674624 } },
        { "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", { 6, 264, 9467, 422333 } },
        { "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", { 44, 1486, 62379, 2103487 } },
        { "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10", { 46, 2079, 89890, 3894594 } },
        /* En passant that uncovers a check along the rank, castling out of an attacked b-file, promotion with check. */
        { "8/8/8/K2pP2r/8/8/8/4k3 w - d6 0 1", { 6 } },
        { "r3k2r/8/8/8/8/8/8/1R2K2R b Kkq - 0 1", { 26 } },
    };
    for (size_t i = 0; i < COUNT(P); i++)
        for (int d = 0; d < 5 && P[i].n[d]; d++) {
            uint64_t n = rc_engine_perft(e, P[i].fen, d + 1);
            CHECK(n == P[i].n[d], "%s depth %d: %llu, not %llu", P[i].fen, d + 1, (unsigned long long)n, (unsigned long long)P[i].n[d]);
        }
    CHECK(rc_engine_perft(e, "nonsense", 1) == 0, "a bad FEN");
    CHECK(rc_engine_perft(e, START, 0) == 1, "depth 0");
}

/* The incremental hash and accumulators must equal the ones made from scratch. */
static int state_is_consistent(Engine *eng, const Position *pos) {
    if (pos->hash != generate_hash(pos)) return 0;
    Accumulator fresh;
    memset(&fresh, 0, sizeof(fresh));
    nnue_refresh_persp(pos, WHITE, &fresh);
    nnue_refresh_persp(pos, BLACK, &fresh);
    return !memcmp(&fresh, &eng->acc[eng->acc_ply], sizeof(fresh));
}

static void test_incremental_state(rc_engine *e) {
    Engine *eng = &e->core;
    int positions = 0;
    for (size_t i = 0; i < COUNT(BENCH_FENS); i++) {
        Position pos;
        CHECK(parse_fen(&pos, BENCH_FENS[i]), "%s", BENCH_FENS[i]);
        nnue_refresh(eng, &pos);
        for (int ply = 0; ply < 60; ply++) {
            MoveList list;
            generate_legal(eng, &pos, &list);
            if (!list.count) break;
            Move m = list.moves[rnd((uint32_t)list.count)];
            Position before = pos;
            UndoInfo undo;
            make_move(eng, &pos, m, &undo);
            CHECK(state_is_consistent(eng, &pos), "position %zu, ply %d", i, ply);
            undo_move(eng, &pos, m, &undo);
            CHECK(pos.hash == before.hash && !memcmp(pos.pieces, before.pieces, sizeof(pos.pieces)) && !memcmp(pos.occ, before.occ, sizeof(pos.occ)) &&
                  !memcmp(pos.mailbox, before.mailbox, sizeof(pos.mailbox)) && pos.ep == before.ep && pos.castling == before.castling && pos.halfmove == before.halfmove,
                  "undo, position %zu, ply %d", i, ply);
            make_move(eng, &pos, m, &undo);
            eng->acc[0] = eng->acc[eng->acc_ply];
            eng->acc_ply = 0;
            positions++;
        }
    }
    CHECK(positions > 3000, "%d positions", positions);
}

static void test_fen_and_moves(rc_engine *e) {
    rc_line out[4];
    static const char *const BAD[] = {
        "", " ", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1",
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1", "rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR/8 w KQkq - 0 1", "rnbqkbnr/ppppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        "rnbqkbnr/ppppxppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkX - 0 1",
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e9 0 1", "8/8/8/8/8/8/8/K7 w - - 0 1", "k7/8/8/8/8/8/8/KK6 w - - 0 1",
        "k6P/8/8/8/8/8/8/K7 w - - 0 1", "4k3/8/8/8/8/8/4R3/4K3 w - - 0 1" /* Black, not to move, is in check */,
        "qqqqqqqk/qqqqqqqq/qqqq4/8/8/8/8/K7 b - - 0 1" /* 20 pieces */,
    };
    for (size_t i = 0; i < COUNT(BAD); i++) CHECK(rc_engine_search(e, BAD[i], NULL, 100, 0, 1, out) == RC_ERR_FEN, "\"%s\"", BAD[i]);

    static const struct { const char *fen, *moves; int result; } M[] = {
        { START, NULL, 1 }, { START, "", 1 }, { START, "  e2e4\n e7e5 ", 1 }, { "4k3/8/8/8/8/8/8/4K2R w K", NULL, 1 },
        { START, "e2e5", RC_ERR_MOVES }, { START, "e2e4 e2e4", RC_ERR_MOVES }, { START, "e2", RC_ERR_MOVES }, { START, "e2e4e5", RC_ERR_MOVES },
        { START, "z9z9", RC_ERR_MOVES }, { START, "E2E4", RC_ERR_MOVES }, { START, "e2e4x", RC_ERR_MOVES }, { START, "g1f3q", 1 },
        { "4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8", RC_ERR_MOVES }, { "4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8n", 1 },
        { "4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1", 1 }, { "4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1h1", RC_ERR_MOVES },
        { "4k3/8/8/8/8/8/8/4K2R w - - 0 1", "e1g1", RC_ERR_MOVES }, { "4k3/8/8/8/8/8/8/4K3 w KQ - 0 1", "e1g1", RC_ERR_MOVES },
        { "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1", "e1f1", 1 }, { "4k3/8/8/8/8/8/5r2/4K3 w - - 0 1", "e1e2", RC_ERR_MOVES },
        /* Castling rights without a king at home, and an en passant square without a pawn, must not break anything. */
        { "8/8/4k3/8/8/4K3/8/8 w KQkq e6 0 1", NULL, 1 }, { "4k3/8/8/8/8/8/4K3/8 b KQkq - 0 1", NULL, 1 },
    };
    for (size_t i = 0; i < COUNT(M); i++) {
        int r = rc_engine_search(e, M[i].fen, M[i].moves, 200, 0, 1, out);
        CHECK(r == M[i].result, "%s moves %s: %d", M[i].fen, M[i].moves ? M[i].moves : "-", r);
    }
    CHECK(rc_engine_search(e, NULL, NULL, 1, 0, 1, out) == RC_ERR_ARGUMENT, "no FEN");
    CHECK(rc_engine_search(NULL, START, NULL, 1, 0, 1, out) == RC_ERR_ARGUMENT, "no engine");
    CHECK(rc_engine_search(e, START, NULL, 1, 0, 1, NULL) == RC_ERR_ARGUMENT, "no result");
    CHECK(rc_engine_search(e, START, NULL, 1, 0, 0, out) == RC_ERR_ARGUMENT, "multipv 0");
    CHECK(rc_engine_search(e, START, NULL, 1, 0, 5, out) == RC_ERR_ARGUMENT, "multipv 5");
    CHECK(rc_engine_search(e, START, NULL, 1, -1, 1, out) == RC_ERR_ARGUMENT, "negative time");
    rc_engine_stop(NULL); rc_engine_free(NULL); rc_engine_new_game(NULL);
}

static void test_ends(rc_engine *e) {
    rc_line out[4];
    CHECK(rc_engine_search(e, "7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", NULL, 1000, 0, 1, out) == 0, "checkmate");
    CHECK(rc_engine_search(e, "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", NULL, 1000, 0, 4, out) == 0, "stalemate");
    CHECK(rc_engine_search(e, START, "f2f3 e7e5 g2g4 d8h4", 1000, 0, 1, out) == 0, "fool's mate");
    CHECK(rc_engine_search(e, "k7/8/8/8/8/8/8/K7 w - - 0 1", NULL, 1000, 0, 4, out) == 3 && out[0].cp == 0 && !out[0].has_mate, "bare kings");

    /* The mate on the 100th half-move counts; any other 100th half-move is a draw. */
    int n = rc_engine_search(e, "7k/8/6K1/8/8/8/8/R7 w - - 99 80", NULL, 5000, 0, 1, out);
    CHECK(n == 1 && out[0].mate == 1 && !strcmp(out[0].uci, "a1a8"), "mate on the 100th half-move: %s", out[0].uci);
    n = rc_engine_search(e, "7k/8/5K2/8/8/8/8/R7 w - - 99 80", NULL, 5000, 0, 1, out);
    CHECK(n == 1 && !out[0].has_mate && out[0].cp == 0, "drawn by the fifty-move rule: %d", out[0].cp);
    n = rc_engine_search(e, "7k/8/5K2/8/8/8/8/R7 w - - 0 1", NULL, 20000, 0, 1, out);
    CHECK(n == 1 && (out[0].has_mate ? out[0].mate > 0 : out[0].cp > 200), "the same rook wins with a fresh counter");

    /* Knight against knight is no automatic draw: the engine must see the mate in the corner. */
    n = rc_engine_search(e, "kb6/p7/1K6/8/2N5/8/8/8 w - - 0 1", NULL, 20000, 0, 1, out);
    CHECK(n == 1, "smothered corner");
    n = rc_engine_search(e, "k1K5/n7/8/8/3N4/8/8/8 w - - 0 1", NULL, 5000, 0, 1, out);
    CHECK(n == 1 && !out[0].has_mate, "no mate yet");
    n = rc_engine_search(e, "kn6/8/1K6/3N4/8/8/8/8 w - - 0 1", NULL, 5000, 0, 1, out);
    CHECK(n == 1 && out[0].mate == 1 && !strcmp(out[0].uci, "d5c7"), "a knight mates against a knight: %s", out[0].uci);
}

/* ---- Search ----------------------------------------------------------------------------------------------------- */

static void test_mates(rc_engine *e) {
    int found[4] = { 0 }, total[4] = { 0 };
    for (size_t i = 0; i < COUNT(MATES); i += STEP) {
        rc_line out[4];
        rc_engine_new_game(e);
        int n = rc_engine_search(e, MATES[i].fen, NULL, 1000000, 0, 1, out), want = MATES[i].moves;
        total[want]++;
        found[want] += n == 1 && out[0].mate == want;
        CHECK(n == 1 && out[0].has_mate && out[0].mate == want, "mate in %d: %s gives %s, mate %d, cp %d", want, MATES[i].fen, out[0].uci, out[0].mate, out[0].cp);
        rc_engine_new_game(e);
        n = rc_engine_search(e, MATES[i].fen, NULL, 400000, 0, 4, out);
        CHECK(n >= 1 && out[0].has_mate && out[0].mate == want, "four lines, mate in %d: %s gives %s, mate %d, cp %d", want, MATES[i].fen, out[0].uci, out[0].mate, out[0].cp);
    }
    printf("  mates found: %d of %d in 1, %d of %d in 2, %d of %d in 3\n", found[1], total[1], found[2], total[2], found[3], total[3]);

    rc_line out[4];
    int n = rc_engine_search(e, "7k/8/6K1/8/8/8/8/1Q6 b - - 0 1", NULL, 10000, 0, 1, out);
    CHECK(n == 1 && out[0].mate == -1, "being mated: %d", out[0].mate);
}

static int cmp_double(const void *a, const void *b) { double x = *(const double *)a, y = *(const double *)b; return (x > y) - (x < y); }

static int line_score(const rc_line *l) { return !l->has_mate ? l->cp : l->mate > 0 ? 100000 - l->mate : -100000 - l->mate; }

/*
   MultiPV against single-PV. The shape must always hold: as many lines as asked for (or as there are moves), different
   legal moves, best first, one depth. The scores are compared with independent single-PV searches: every line with a
   search of the position after its move, and the first line with a plain search.
*/
static void test_multipv(rc_engine *e) {
    enum { DEPTH = 9 };
    rc_engine *other = rc_engine_new(16);
    static double diff[4 * RC_BENCH_POSITIONS], regret[RC_BENCH_POSITIONS];
    size_t nd = 0, nr = 0;
    int same_best = 0;
    for (size_t i = 0; i < COUNT(BENCH_FENS); i += STEP) {
        char moves[256][6];
        int check, legal = rc_engine_legal_moves(e, BENCH_FENS[i], NULL, moves, &check);
        for (int pv = 1; pv <= 4; pv++) {
            rc_line l[4];
            rc_limits lim = { 0, 0, DEPTH, pv };
            rc_engine_new_game(e);
            int n = rc_engine_search_limits(e, BENCH_FENS[i], NULL, &lim, l);
            CHECK(n == (legal < pv ? legal : pv), "%s: %d lines of %d", BENCH_FENS[i], n, pv);
            for (int k = 0; k < n; k++) {
                int is_move = 0;
                for (int m = 0; m < legal; m++) is_move |= !strcmp(moves[m], l[k].uci);
                CHECK(is_move, "%s: %s is not legal", BENCH_FENS[i], l[k].uci);
                CHECK(k == 0 || line_score(&l[k - 1]) >= line_score(&l[k]), "%s: line %d is better than line %d", BENCH_FENS[i], k + 1, k);
                CHECK(l[k].depth == l[0].depth, "%s: depths differ", BENCH_FENS[i]);
                for (int j = 0; j < k; j++) CHECK(strcmp(l[j].uci, l[k].uci), "%s: %s twice", BENCH_FENS[i], l[k].uci);
            }
            if (pv != 4) continue;

            rc_line single[4], after[4];
            rc_limits one = { 0, 0, DEPTH, 1 }, below = { 0, 0, DEPTH - 1, 1 };
            rc_engine_new_game(other);
            rc_engine_search_limits(other, BENCH_FENS[i], NULL, &one, single);
            same_best += !strcmp(single[0].uci, l[0].uci);
            int best = -1000000;
            for (int m = 0; m < legal; m++) {
                rc_engine_new_game(other);
                int r = rc_engine_search_limits(other, BENCH_FENS[i], moves[m], &below, after), score;
                if (r == 0) { legal = 0; break; } /* mate or stalemate on the board: nothing to compare */
                score = -line_score(&after[0]);
                if (score > best) best = score;
                for (int k = 0; k < n; k++)
                    if (!strcmp(moves[m], l[k].uci) && abs(score) < 90000 && !l[k].has_mate) diff[nd++] = abs(score - l[k].cp);
            }
            if (legal && best < 90000) {
                int r = rc_engine_search_limits(other, BENCH_FENS[i], l[0].uci, &below, after);
                if (r > 0) regret[nr++] = best + line_score(&after[0]);
            }
        }
    }
    qsort(diff, nd, sizeof(double), cmp_double);
    qsort(regret, nr, sizeof(double), cmp_double);
    printf("  MultiPV 4 at depth %d: first line = single-PV move in %d of %d; line against its own search: median %.0f cp, 90 %% within %.0f cp (%zu lines); first line behind the best move: median %.0f cp, 90 %% within %.0f cp\n",
           DEPTH, same_best, (int)(COUNT(BENCH_FENS) / STEP), diff[nd / 2], diff[nd * 9 / 10], nd, regret[nr / 2], regret[nr * 9 / 10]);
    CHECK(nd > 300 / STEP && diff[nd / 2] <= 20 && diff[nd * 9 / 10] <= 90, "the scores of the lines are off");
    CHECK(nr > 80 / STEP && regret[nr / 2] <= 10 && regret[nr * 9 / 10] <= 45, "the first line is not the best move");
    rc_engine_free(other);
}

static void test_node_limit(rc_engine *e) {
    static const uint64_t LIMITS[] = { 1, 2, 3, 10, 57, 100, 150, 200, 333, 700, 1000, 3500, 20000 };
    int exact = 0, total = 0;
    for (size_t i = 0; i < COUNT(BENCH_FENS); i++)
        for (size_t k = 0; k < COUNT(LIMITS); k++) {
            rc_line out[4];
            rc_engine_new_game(e);
            int pv = 1 + (int)(i + k) % 4, n = rc_engine_search(e, BENCH_FENS[i], NULL, LIMITS[k], 0, pv, out);
            uint64_t used = rc_engine_last_nodes(e);
            /* Fewer only when every line is a proven mate, or the search ran out of depth. */
            int early = n > 0 && (out[0].has_mate || out[0].depth == MAX_PLY - 1);
            CHECK(n > 0 && (used == LIMITS[k] || (early && used < LIMITS[k])), "%s: %llu nodes of %llu", BENCH_FENS[i], (unsigned long long)used, (unsigned long long)LIMITS[k]);
            exact += used == LIMITS[k]; total++;
        }
    printf("  node limit met exactly in %d of %d searches, never exceeded; the others ended early with a proven mate\n", exact, total);
}

static void test_repetition(rc_engine *e) {
    /* White is a queen down and can check for ever: Qe8+ Kh7 Qh5+ Kg8. */
    const char *fen = "6k1/6p1/8/7Q/8/8/qr4P1/7K w - - 0 1";
    rc_line out[4];
    rc_engine_new_game(e);
    int n = rc_engine_search(e, fen, NULL, 100000, 0, 1, out);
    CHECK(n == 1 && !out[0].has_mate && out[0].cp == 0 && !strcmp(out[0].uci, "h5e8"), "perpetual check: %s %d", out[0].uci, out[0].cp);

    /* The winning side must see that a move repeats a position of the game. K + R against K: after these moves Ra1-a2 is
       the third time for one position. Only the move list can tell. */
    const char *win = "4k3/8/8/8/8/8/R7/4K3 w - - 0 1";
    const char *moves = "a2a1 e8d8 a1a2 d8e8 a2a1 e8d8";
    Position pos;
    Engine *eng = &e->core;
    CHECK(set_up(eng, &pos, win, moves) == 0 && eng->pos_history_count == 7, "history of %d", eng->pos_history_count);
    Move back = parse_move(eng, &pos, "a1a2", 4), other = parse_move(eng, &pos, "a1a3", 4);
    UndoInfo undo;
    make_move(eng, &pos, back, &undo); eng->pos_history[eng->pos_history_count++] = pos.hash;
    CHECK(is_draw(eng, &pos, 1), "a1a2 repeats");
    eng->pos_history_count--; undo_move(eng, &pos, back, &undo);
    make_move(eng, &pos, other, &undo); eng->pos_history[eng->pos_history_count++] = pos.hash;
    CHECK(!is_draw(eng, &pos, 1), "a1a3 is new");
    eng->pos_history_count--; undo_move(eng, &pos, other, &undo);

    rc_line four[4];
    rc_engine_new_game(e);
    n = rc_engine_search(e, win, moves, 50000, 0, 4, four);
    CHECK(n == 4 && strcmp(four[0].uci, "a1a2") && (four[0].has_mate || four[0].cp > 200), "the winner avoids the repetition: %s", four[0].uci);

    /* The pawn that just moved two squares: chess.js counts the position after 1.e4 as repeated once the knights are
       back, because no black pawn stands next to e4. */
    CHECK(set_up(eng, &pos, START, "e2e4 g8f6 g1f3 f6g8") == 0, "moves");
    Move home = parse_move(eng, &pos, "f3g1", 4);
    make_move(eng, &pos, home, &undo); eng->pos_history[eng->pos_history_count++] = pos.hash;
    CHECK(is_draw(eng, &pos, 1), "the position after 1.e4 comes back");
    /* With a black pawn on d4 the en passant square belongs to the key, so the position is not the same. */
    CHECK(set_up(eng, &pos, "rnbqkbnr/ppp1pppp/8/8/3p4/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4 g8f6 g1f3 f6g8") == 0, "moves");
    home = parse_move(eng, &pos, "f3g1", 4);
    make_move(eng, &pos, home, &undo); eng->pos_history[eng->pos_history_count++] = pos.hash;
    CHECK(!is_draw(eng, &pos, 1), "en passant was possible the first time");

    /* A very long game: 3,000 half-moves without a capture. */
    static char game[3000 * 5 + 1];
    static const char *const SHUFFLE[] = { "g1f3 ", "g8f6 ", "f3g1 ", "f6g8 " };
    for (int i = 0; i < 3000; i++) memcpy(game + 5 * i, SHUFFLE[i % 4], 6);
    CHECK(rc_engine_search(e, START, game, 2000, 0, 2, out) == 2, "a long game");
}

static void test_repeatable(rc_engine *e) {
    rc_engine *small = rc_engine_new(16);
    for (size_t i = 0; i < COUNT(BENCH_FENS); i += 5) {
        rc_line a[4], b[4], c[4];
        rc_engine_search(e, BENCH_FENS[i], NULL, 5000, 0, 4, a); /* fill the tables with something else */
        rc_engine_new_game(e);
        int na = rc_engine_search(e, BENCH_FENS[i], NULL, 3000, 0, 4, a);
        rc_engine_new_game(e);
        int nb = rc_engine_search(e, BENCH_FENS[i], NULL, 3000, 0, 4, b);
        rc_engine_new_game(small);
        int nc = rc_engine_search(small, BENCH_FENS[i], NULL, 3000, 0, 4, c);
        CHECK(na == nb && nb == nc && !memcmp(a, b, sizeof(rc_line) * (size_t)na) && !memcmp(a, c, sizeof(rc_line) * (size_t)na), "%s", BENCH_FENS[i]);
    }
    rc_engine_free(small);
}

static void test_bench(void) {
    uint64_t nodes, signature = rc_engine_bench(&nodes);
    CHECK(signature == RC_BENCH_SIGNATURE && nodes == RC_BENCH_NODES, "signature 0x%016llx, %llu nodes", (unsigned long long)signature, (unsigned long long)nodes);
    /* The reduction table comes from log(); no entry may sit so close to a whole number that another libm rounds it
       the other way. */
    for (int d = 1; d < 64; d++)
        for (int m = 1; m < 64; m++) {
            double r = log((double)d) * log((double)m) / 2.1350 + 0.2319;
            CHECK(fabs(r - round(r)) > 1e-6, "reduction %d, %d", d, m);
        }
}

/* ---- Time and threads ------------------------------------------------------------------------------------------- */

static double thread_cpu_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

/* On a busy machine the system can pause the thread for longer than the whole search, so the worst wall time says
   nothing about the engine. What it controls is the CPU time it still uses after the limit, and the usual wall time. */
static void test_movetime(rc_engine *e) {
    enum { SEARCHES = 21 };
    double over[SEARCHES], worst_cpu = 0;
    for (int i = 0; i < SEARCHES; i++) {
        rc_line out[4];
        int limit = 20 + 5 * i;
        int64_t t = now_ns();
        double cpu = thread_cpu_ms();
        int n = rc_engine_search(e, BENCH_FENS[5 + i], NULL, 0, limit, 1, out);
        cpu = thread_cpu_ms() - cpu;
        double ms = ms_since(t);
        CHECK(n == 1 && ms >= limit - 1, "ended after %.1f of %d ms", ms, limit);
        over[i] = ms - limit;
        if (cpu - limit > worst_cpu) worst_cpu = cpu - limit;
    }
    qsort(over, SEARCHES, sizeof(double), cmp_double);
    CHECK(worst_cpu < 10, "%.1f ms of CPU time over the limit", worst_cpu);
    CHECK(over[SEARCHES / 2] < 50, "median %.1f ms over the limit", over[SEARCHES / 2]);
    printf("  movetime exceeded by at most %.1f ms of CPU time; wall time: median %.1f ms, worst %.1f ms\n", worst_cpu, over[SEARCHES / 2], over[SEARCHES - 1]);
}

typedef struct { rc_engine *e; const char *fen; int multipv, result; rc_line out[4]; int64_t ended; atomic_int started; uint64_t nodes; } Job;

static void *run_job(void *arg) {
    Job *j = arg;
    atomic_store(&j->started, 1);
    j->result = rc_engine_search(j->e, j->fen, NULL, j->nodes, 0, j->multipv, j->out);
    j->ended = now_ns();
    return NULL;
}

static void sleep_us(long us) { struct timespec ts = { us / 1000000, (us % 1000000) * 1000 }; nanosleep(&ts, NULL); }

static void test_stop(rc_engine *e) {
    enum { TRIALS = 200 };
    static double ms[TRIALS];
    for (int i = 0; i < TRIALS; i++) {
        Job j = { .e = e, .fen = BENCH_FENS[5 + i % 50], .multipv = 1 + i % 4 };
        pthread_t t;
        atomic_init(&j.started, 0);
        if (pthread_create(&t, NULL, run_job, &j)) { CHECK(0, "no thread"); return; }
        while (!atomic_load(&j.started)) sleep_us(50);
        sleep_us(2000 + rnd(8000));
        int64_t asked = now_ns();
        rc_engine_stop(e);
        pthread_join(t, NULL);
        ms[i] = (double)(j.ended - asked) / 1e6;
        CHECK(j.result >= 1 && j.result <= j.multipv, "%d lines of %d", j.result, j.multipv);
    }
    qsort(ms, TRIALS, sizeof(double), cmp_double);
    printf("  stop to answer over %d unlimited searches: median %.3f ms, 99 %% %.3f ms, worst %.3f ms\n", TRIALS, ms[TRIALS / 2], ms[TRIALS * 99 / 100], ms[TRIALS - 1]);
    CHECK(ms[TRIALS - 1] < 50, "%.1f ms", ms[TRIALS - 1]);

    /* A stop without a search has no effect on the next one. */
    rc_line out[4];
    rc_engine_stop(e);
    rc_engine_new_game(e);
    CHECK(rc_engine_search(e, START, NULL, 20000, 0, 1, out) == 1 && rc_engine_last_nodes(e) == 20000, "an old stop is forgotten");
}

static void test_parallel_engines(void) {
    enum { THREADS = 4 };
    rc_engine *engines[THREADS];
    Job serial[THREADS], jobs[THREADS];
    pthread_t t[THREADS];
    for (int i = 0; i < THREADS; i++) {
        engines[i] = rc_engine_new(1);
        serial[i] = (Job){ .e = engines[i], .fen = BENCH_FENS[10 + i], .multipv = 1 + i, .nodes = 30000 };
        run_job(&serial[i]);
        rc_engine_new_game(engines[i]);
        jobs[i] = (Job){ .e = engines[i], .fen = BENCH_FENS[10 + i], .multipv = 1 + i, .nodes = 30000 };
    }
    for (int i = 0; i < THREADS; i++) pthread_create(&t[i], NULL, run_job, &jobs[i]);
    for (int i = 0; i < THREADS; i++) {
        pthread_join(t[i], NULL);
        CHECK(jobs[i].result == serial[i].result && !memcmp(jobs[i].out, serial[i].out, sizeof(rc_line) * (size_t)jobs[i].result), "engine %d", i);
        rc_engine_free(engines[i]);
    }
}

static void test_calls_during_a_search(void) {
    /* new_game and a second search wait for the running search; free stops it. */
    rc_engine *e = rc_engine_new(1);
    Job a = { .e = e, .fen = START, .multipv = 1, .nodes = 200000 }, b = { .e = e, .fen = START, .multipv = 4, .nodes = 2000 };
    pthread_t ta, tb;
    pthread_create(&ta, NULL, run_job, &a);
    pthread_create(&tb, NULL, run_job, &b);
    rc_engine_new_game(e);
    pthread_join(ta, NULL);
    pthread_join(tb, NULL);
    CHECK(a.result == 1 && b.result == 4, "%d and %d lines", a.result, b.result);

    Job endless = { .e = e, .fen = START, .multipv = 1 };
    pthread_create(&ta, NULL, run_job, &endless);
    while (!atomic_load(&endless.started)) sleep_us(50);
    sleep_us(20000);
    int64_t t = now_ns();
    rc_engine_free(e);
    CHECK(ms_since(t) < 1000, "free took %.0f ms", ms_since(t));
    pthread_join(ta, NULL);
    CHECK(endless.result == 1, "the stopped search still answers");
}

/* ---- Fuzz ------------------------------------------------------------------------------------------------------- */

static int search_and_check(rc_engine *e, const char *fen, const char *moves) {
    static char legal[256][6];
    rc_line out[4];
    int check, n = rc_engine_legal_moves(e, fen, moves, legal, &check);
    if (n < 0) return n;
    int pv = 1 + (int)rnd(4);
    uint64_t nodes = 1 + rnd(rnd(8) ? 1500 : 20000);
    int r = rc_engine_search(e, fen, moves, nodes, 0, pv, out);
    CHECK(n == 0 ? r == 0 : (r >= 1 && r <= pv), "%s moves %s: %d lines, %d legal moves", fen, moves ? moves : "-", r, n);
    CHECK(rc_engine_last_nodes(e) <= nodes, "too many nodes");
    for (int i = 0; i < r; i++) {
        int ok = 0;
        for (int k = 0; k < n; k++) ok |= !strcmp(legal[k], out[i].uci);
        CHECK(ok, "illegal move %s in %s moves %s", out[i].uci, fen, moves ? moves : "-");
        CHECK(out[i].has_mate ? out[i].mate != 0 && out[i].cp == 0 : out[i].mate == 0 && abs(out[i].cp) <= 20000, "score of %s", out[i].uci);
    }
    return r;
}

static void fuzz(rc_engine *e, int positions) {
    static char moves[400 * 6];
    int done = 0, games = 0, ends = 0;
    while (done < positions) {
        /* A random game; one position in every eight half-moves or so is searched, with its whole move list. */
        const char *fen = rnd(2) ? START : BENCH_FENS[rnd(RC_BENCH_POSITIONS)];
        size_t len = 0;
        moves[0] = '\0';
        rc_engine_new_game(e);
        games++;
        for (int ply = 0; ply < 300 && done < positions; ply++) {
            char legal[256][6];
            int check, n = rc_engine_legal_moves(e, fen, moves, legal, &check);
            if (n <= 0) { CHECK(n == 0, "%s moves %s: error %d", fen, moves, n); ends++; search_and_check(e, fen, moves); break; }
            if (!rnd(8)) { search_and_check(e, fen, moves); done++; }
            const char *m = legal[rnd((uint32_t)n)];
            len += (size_t)snprintf(moves + len, sizeof(moves) - len, "%s ", m);
        }
    }
    printf("  %d positions of %d random games searched (%d games played to mate or stalemate)\n", done, games, ends);

    /* Broken FENs: random edits of good ones. Either refused or searched, never a crash. */
    static const char ALPHABET[] = "pnbrqkPNBRQK12345678/ wbKQkq-abcdefgh0369x";
    int accepted = 0, edits = positions * 20;
    for (int i = 0; i < edits; i++) {
        char fen[128];
        snprintf(fen, sizeof(fen), "%s", BENCH_FENS[rnd(RC_BENCH_POSITIONS)]);
        for (uint32_t k = 1 + rnd(4); k; k--) {
            size_t at = rnd((uint32_t)strlen(fen));
            if (rnd(6)) fen[at] = ALPHABET[rnd(sizeof(ALPHABET) - 1)]; else fen[at] = '\0';
            if (!fen[0]) break;
        }
        accepted += search_and_check(e, fen, NULL) >= 0;
    }
    printf("  %d edited FENs: %d searched, the others refused\n", edits, accepted);

    /* Odd but readable boards: up to 15 pieces a side of any kind, so also 15 queens. */
    accepted = 0;
    for (int i = 0; i < positions; i++) {
        char board[64], fen[128];
        memset(board, 0, sizeof(board));
        int queens = !rnd(4);
        for (int side = 0; side < 2; side++) {
            size_t sq;
            do sq = rnd(64); while (board[sq]);
            board[sq] = side ? 'k' : 'K';
            for (uint32_t k = rnd(16); k; k--) {
                do sq = rnd(64); while (board[sq]);
                char p = queens ? 'q' : "pnbrq"[rnd(5)];
                if (p == 'p' && (sq < 8 || sq > 55)) p = 'n';
                board[sq] = side ? p : (char)(p - 'a' + 'A');
            }
        }
        size_t len = 0;
        for (int r = 0; r < 8; r++) {
            for (int f = 0; f < 8; f++) {
                char p = board[r * 8 + f];
                fen[len++] = p ? p : '1';
            }
            fen[len++] = r < 7 ? '/' : ' ';
        }
        snprintf(fen + len, sizeof(fen) - len, "%c KQkq - 0 1", "wb"[rnd(2)]);
        accepted += search_and_check(e, fen, NULL) >= 0;
    }
    printf("  %d random boards: %d searched, the others had a king that could be taken\n", positions, accepted);
}

/* ----------------------------------------------------------------------------------------------------------------- */

#define RUN(call) do { current = #call; int64_t t0 = now_ns(); int before = failures; call; printf("%s %s (%.0f ms)\n", failures == before ? "ok  " : "FAIL", #call, ms_since(t0)); } while (0)

int main(int argc, char **argv) {
    setvbuf(stdout, NULL, _IONBF, 0);
    rc_engine *e = rc_engine_new(16);
    if (!e) return 1;
    if (argc > 1 && !strcmp(argv[1], "fuzz")) {
        if (argc > 3) rng_state = strtoull(argv[3], NULL, 0) | 1;
        RUN(fuzz(e, argc > 2 ? atoi(argv[2]) : 2000));
    } else if (argc > 1 && !strcmp(argv[1], "threads")) {
        RUN(test_stop(e));
        RUN(test_parallel_engines());
        RUN(test_calls_during_a_search());
    } else {
        RUN(test_perft(e));
        RUN(test_incremental_state(e));
        RUN(test_fen_and_moves(e));
        RUN(test_ends(e));
        RUN(test_mates(e));
        RUN(test_multipv(e));
        RUN(test_node_limit(e));
        RUN(test_repetition(e));
        RUN(test_repeatable(e));
        RUN(test_bench());
        RUN(test_movetime(e));
        RUN(test_stop(e));
        RUN(test_parallel_engines());
        RUN(test_calls_during_a_search());
    }
    rc_engine_free(e);
    printf("%s: %d checks, %d failed\n", rc_engine_version(), checks, failures);
    return failures ? 1 : 0;
}
