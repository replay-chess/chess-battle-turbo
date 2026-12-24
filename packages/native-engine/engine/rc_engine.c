/* rc_engine.c: the C interface of rc_engine.h over the engine core in chal.h. */

#include "rc_engine_internal.h"

#include <pthread.h>

#include "chal.h"
#include "bench_positions.h"

/* Change it together with every edit that can change a move, then calibrate again (see README.md). */
#define RC_ENGINE_VERSION "chal-2.0.0-rc1"

/*
   The network's units are not Stockfish's centipawns. The draw rule (30 cp), the loss limits of the strength table and
   the texts of the apps were made with Stockfish's scale, so scores are converted once, here, for both platforms.
   Measured by calibration/scale.ts; the numbers are in ladder/calibration-native.json.
*/
enum { CP_NUM = 42, CP_DEN = 100 };

struct rc_engine {
    Engine core;
    pthread_mutex_t lock; /* held during a search and by every call that changes `core` */
};

_Static_assert(MAX_LINES == 4, "rc_engine_search fills at most four lines");

static pthread_once_t tables_once = PTHREAD_ONCE_INIT;

static void init_tables(void) { init_attacks(); init_zobrist(); init_lmr(); nnue_init(); }

static void reset(Engine *eng) {
    tt_clear(eng);
    memset(eng->history, 0, sizeof(eng->history));
    memset(eng->killers, 0, sizeof(eng->killers));
}

rc_engine *rc_engine_new(int hash_mb) {
    pthread_once(&tables_once, init_tables);
    if (hash_mb < 1) hash_mb = 1;
    if (hash_mb > 1024) hash_mb = 1024;
    void *memory = NULL;
    if (posix_memalign(&memory, _Alignof(rc_engine), sizeof(rc_engine))) return NULL;
    rc_engine *e = memory;
    memset(e, 0, sizeof(*e));
    atomic_init(&e->core.stop_requested, 0);
    if (!tt_allocate(&e->core, (size_t)hash_mb)) { free(e); return NULL; }
    if (pthread_mutex_init(&e->lock, NULL)) { free(e->core.tt); free(e); return NULL; }
    return e;
}

void rc_engine_free(rc_engine *e) {
    if (!e) return;
    rc_engine_stop(e);
    pthread_mutex_lock(&e->lock);
    pthread_mutex_unlock(&e->lock);
    pthread_mutex_destroy(&e->lock);
    free(e->core.tt);
    free(e);
}

void rc_engine_new_game(rc_engine *e) {
    if (!e) return;
    pthread_mutex_lock(&e->lock);
    reset(&e->core);
    pthread_mutex_unlock(&e->lock);
}

void rc_engine_stop(rc_engine *e) {
    if (e) atomic_store_explicit(&e->core.stop_requested, 1, memory_order_relaxed);
}

static int scaled_cp(int score) {
    int n = score * CP_NUM;
    return (n + (n < 0 ? -CP_DEN / 2 : CP_DEN / 2)) / CP_DEN;
}

static void write_line(rc_line *out, const RootLine *l) {
    memset(out, 0, sizeof(*out));
    format_move(l->move, out->uci);
    out->depth = l->depth;
    if (is_mate_score(l->score)) {
        int moves = (mate_plies(l->score) + 1) / 2;
        out->has_mate = 1;
        out->mate = l->score > 0 ? moves : -moves;
    } else out->cp = scaled_cp(l->score);
}

static int set_up(Engine *eng, Position *pos, const char *start_fen, const char *moves) {
    if (!parse_fen(pos, start_fen)) return RC_ERR_FEN;
    return play_moves(eng, pos, moves) ? 0 : RC_ERR_MOVES;
}

int rc_engine_search_limits(rc_engine *e, const char *start_fen, const char *moves, const rc_limits *lim, rc_line out[4]) {
    if (!e || !start_fen || !lim || !out || lim->multipv < 1 || lim->multipv > MAX_LINES || lim->movetime_ms < 0 || lim->depth < 0)
        return RC_ERR_ARGUMENT;
    int64_t started = now_ns(); /* waiting for another search counts as thinking time */

    pthread_mutex_lock(&e->lock);
    Engine *eng = &e->core;
    atomic_store_explicit(&eng->stop_requested, 0, memory_order_relaxed);
    eng->nodes = 0;

    Position pos;
    int result = set_up(eng, &pos, start_fen, moves);
    if (result == 0) {
        eng->node_limit = lim->nodes;
        eng->deadline_ns = lim->movetime_ms ? started + (int64_t)lim->movetime_ms * 1000000 : 0;
        RootLimits root = { lim->depth && lim->depth < MAX_PLY ? lim->depth : MAX_PLY - 1, lim->multipv };
        RootLine lines[MAX_LINES];
        result = search_root(eng, &pos, &root, lines);
        for (int i = 0; i < result; i++) write_line(&out[i], &lines[i]);
    }
    pthread_mutex_unlock(&e->lock);
    return result;
}

int rc_engine_search(rc_engine *e, const char *start_fen, const char *moves, uint64_t nodes, int movetime_ms, int multipv,
                     rc_line out[4]) {
    rc_limits lim = { nodes, movetime_ms, 0, multipv };
    return rc_engine_search_limits(e, start_fen, moves, &lim, out);
}

const char *rc_engine_version(void) { return RC_ENGINE_VERSION; }

uint64_t rc_engine_last_nodes(const rc_engine *e) { return e ? e->core.nodes : 0; }

uint64_t rc_engine_perft(rc_engine *e, const char *fen, int depth) {
    if (!e || !fen || depth < 0 || depth > 20) return 0;
    pthread_mutex_lock(&e->lock);
    Position pos;
    uint64_t n = 0;
    if (set_up(&e->core, &pos, fen, NULL) == 0) n = perft(&e->core, &pos, depth);
    pthread_mutex_unlock(&e->lock);
    return n;
}

int rc_engine_legal_moves(rc_engine *e, const char *start_fen, const char *moves, char out[256][6], int *check) {
    if (!e || !start_fen || !out) return RC_ERR_ARGUMENT;
    pthread_mutex_lock(&e->lock);
    Position pos;
    int result = set_up(&e->core, &pos, start_fen, moves);
    if (result == 0) {
        MoveList *list = &e->core.frames[0].list;
        generate_legal(&e->core, &pos, list);
        for (; result < list->count && result < 256; result++) format_move(list->moves[result], out[result]);
        if (check) *check = in_check(&pos, pos.side);
    }
    pthread_mutex_unlock(&e->lock);
    return result;
}

static int allows_mate_in_one(Engine *eng, Position *pos, Move m) {
    UndoInfo undo, reply;
    int found = 0;
    make_move(eng, pos, m, &undo);
    MoveList *list = &eng->frames[1].list;
    generate_legal(eng, pos, list);
    for (int i = 0; i < list->count && !found; i++) {
        make_move(eng, pos, list->moves[i], &reply);
        found = in_check(pos, pos->side) && !has_legal_move(eng, pos);
        undo_move(eng, pos, list->moves[i], &reply);
    }
    undo_move(eng, pos, m, &undo);
    return found;
}

int rc_engine_safe_moves(rc_engine *e, const char *start_fen, const char *moves, char out[256][6]) {
    if (!e || !start_fen || !out) return RC_ERR_ARGUMENT;
    pthread_mutex_lock(&e->lock);
    Position pos;
    int result = set_up(&e->core, &pos, start_fen, moves);
    if (result == 0) {
        MoveList *list = &e->core.frames[0].list;
        generate_legal(&e->core, &pos, list);
        for (int i = 0; i < list->count && result < 256; i++)
            if (!allows_mate_in_one(&e->core, &pos, list->moves[i])) format_move(list->moves[i], out[result++]);
    }
    pthread_mutex_unlock(&e->lock);
    return result;
}

int rc_engine_raw_eval(rc_engine *e, const char *fen, int *eval) {
    if (!e || !fen || !eval) return RC_ERR_ARGUMENT;
    pthread_mutex_lock(&e->lock);
    Position pos;
    int result = set_up(&e->core, &pos, fen, NULL);
    if (result == 0) { nnue_refresh(&e->core, &pos); *eval = nnue_evaluate(&e->core, &pos); }
    pthread_mutex_unlock(&e->lock);
    return result;
}

/* FNV-1a over the bytes of a value, low byte first, so byte order does not matter. */
static uint64_t mix(uint64_t h, uint64_t value) {
    for (int i = 0; i < 8; i++) { h ^= (value >> (8 * i)) & 0xFF; h *= UINT64_C(0x100000001b3); }
    return h;
}

uint64_t rc_engine_bench(uint64_t *nodes) {
    static const rc_limits RUNS[] = {
        { 0, 0, 9, 1 },      /* a fixed depth: how many nodes it takes is part of the signature */
        { 3000, 0, 0, 1 },   /* the strongest rungs */
        { 1000, 0, 0, 4 },   /* the weak rungs: four lines, a cut-off search */
    };
    _Static_assert(sizeof(BENCH_FENS) / sizeof(BENCH_FENS[0]) == RC_BENCH_POSITIONS, "100 bench positions");
    rc_engine *e = rc_engine_new(16);
    uint64_t h = UINT64_C(0xcbf29ce484222325), total = 0;
    if (nodes) *nodes = 0;
    if (!e) return 0;
    for (int i = 0; i < RC_BENCH_POSITIONS; i++) {
        rc_engine_new_game(e);
        for (size_t r = 0; r < sizeof(RUNS) / sizeof(RUNS[0]); r++) {
            rc_line out[4];
            int n = rc_engine_search_limits(e, BENCH_FENS[i], NULL, &RUNS[r], out);
            h = mix(h, (uint64_t)(int64_t)n);
            h = mix(h, rc_engine_last_nodes(e));
            total += rc_engine_last_nodes(e);
            for (int k = 0; k < n; k++) {
                for (const char *c = out[k].uci; *c; c++) h = mix(h, (uint64_t)(unsigned char)*c);
                h = mix(h, (uint64_t)(int64_t)out[k].has_mate);
                h = mix(h, (uint64_t)(int64_t)out[k].mate);
                h = mix(h, (uint64_t)(int64_t)out[k].cp);
                h = mix(h, (uint64_t)(int64_t)out[k].depth);
            }
        }
    }
    rc_engine_free(e);
    if (nodes) *nodes = total;
    return h;
}
