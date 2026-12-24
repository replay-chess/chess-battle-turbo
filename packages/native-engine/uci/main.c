/*
   rc-uci: the engine of the apps behind the UCI protocol, for the calibration harness, the cross-checks with chess.js
   and any chess GUI. It is a development tool and never ships in an app.

     rc-uci            UCI on stdin and stdout
     rc-uci bench      the signature of rc_engine_bench, next to the expected one (exit 1 when they differ)

   Beyond UCI, for the current position: "perft N", "moves" (legal moves, and whether the side is in check), "safe"
   (legal moves that do not allow a mate in one) and "eval" (raw network output).
*/

#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../engine/rc_engine_internal.h"

#define START_FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

typedef struct {
    rc_engine *engine;
    char *fen, *moves; /* the position; moves may be NULL */
    int multipv;

    pthread_t thread;
    int running; /* a thread to join */
    rc_limits limits;
    int infinite;
    atomic_int done, stopped;
} Session;

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec / 1e6;
}

static void nap(void) {
    struct timespec ts = { 0, 200000 };
    nanosleep(&ts, NULL);
}

static void *think(void *arg) {
    Session *s = arg;
    rc_line lines[4];
    double t0 = now_ms();
    int n = rc_engine_search_limits(s->engine, s->fen, s->moves, &s->limits, lines);
    double ms = now_ms() - t0;
    unsigned long long nodes = rc_engine_last_nodes(s->engine);
    if (n < 0) printf("info string error %d\n", n);
    for (int i = 0; i < n; i++) {
        printf("info depth %d multipv %d score %s %d nodes %llu time %.0f nps %.0f pv %s\n", lines[i].depth, i + 1,
               lines[i].has_mate ? "mate" : "cp", lines[i].has_mate ? lines[i].mate : lines[i].cp, nodes, ms,
               ms > 0 ? (double)nodes * 1e3 / ms : 0, lines[i].uci);
    }
    while (s->infinite && !atomic_load(&s->stopped)) nap(); /* UCI: no bestmove before "stop" */
    printf("bestmove %s\n", n > 0 ? lines[0].uci : "(none)");
    fflush(stdout);
    atomic_store(&s->done, 1);
    return NULL;
}

static void wait_for_search(Session *s) {
    if (s->running) pthread_join(s->thread, NULL);
    s->running = 0;
}

static void stop_search(Session *s) {
    if (!s->running) return;
    atomic_store(&s->stopped, 1);
    /* A stop sent before the search has started does nothing, so repeat it until the search has ended. */
    while (!atomic_load(&s->done)) { rc_engine_stop(s->engine); nap(); }
    wait_for_search(s);
}

static char *copy(const char *text, size_t n) {
    char *out = malloc(n + 1);
    if (!out) { fputs("out of memory\n", stderr); exit(1); }
    memcpy(out, text, n);
    out[n] = '\0';
    return out;
}

static void set_position(Session *s, const char *args) {
    const char *moves = strstr(args, " moves"), *fen = NULL;
    size_t len = 0;
    if (!strncmp(args, "startpos", 8)) { fen = START_FEN; len = strlen(START_FEN); }
    else if (!strncmp(args, "fen ", 4)) { fen = args + 4; len = moves ? (size_t)(moves - fen) : strlen(fen); }
    if (!fen) return;
    free(s->fen);
    free(s->moves);
    s->fen = copy(fen, len);
    s->moves = moves ? copy(moves + 6, strlen(moves + 6)) : NULL;
}

static long long option(const char *line, const char *name) {
    const char *p = strstr(line, name);
    return p ? atoll(p + strlen(name)) : 0;
}

static void go(Session *s, const char *line) {
    memset(&s->limits, 0, sizeof(s->limits));
    long long nodes = option(line, " nodes "), movetime = option(line, " movetime "), depth = option(line, " depth ");
    s->limits.nodes = nodes > 0 ? (uint64_t)nodes : 0;
    s->limits.movetime_ms = movetime > 0 ? (int)movetime : 0;
    s->limits.depth = depth > 0 ? (int)depth : 0;
    s->limits.multipv = s->multipv;
    if (strstr(line, "time ") && !movetime) { /* a clock, for play in a GUI: a plain share of the time that is left */
        int black = s->fen && strstr(s->fen, " b ") != NULL, plies = 0;
        for (const char *c = s->moves; c && *c; c++) plies += (*c != ' ' && (c == s->moves || c[-1] == ' '));
        if (plies % 2) black = !black;
        long long left = option(line, black ? " btime " : " wtime "), inc = option(line, black ? " binc " : " winc ");
        long long ms = left / 30 + inc * 3 / 4;
        if (ms > left - 50) ms = left - 50;
        s->limits.movetime_ms = ms > 5 ? (int)ms : 5;
    }
    s->infinite = strstr(line, " infinite") != NULL;
    atomic_store(&s->done, 0);
    atomic_store(&s->stopped, 0);
    if (pthread_create(&s->thread, NULL, think, s)) { puts("bestmove (none)"); return; }
    s->running = 1;
}

static void list_moves(Session *s) {
    char moves[256][6];
    int check = 0, n = rc_engine_legal_moves(s->engine, s->fen, s->moves, moves, &check);
    printf("moves %d check %d", n, check);
    for (int i = 0; i < n; i++) printf(" %s", moves[i]);
    printf("\n");
}

static void list_safe_moves(Session *s) {
    char moves[256][6];
    int n = rc_engine_safe_moves(s->engine, s->fen, s->moves, moves);
    printf("safe %d", n);
    for (int i = 0; i < n; i++) printf(" %s", moves[i]);
    printf("\n");
}

static int bench(void) {
    uint64_t nodes = 0;
    double t0 = now_ms();
    uint64_t signature = rc_engine_bench(&nodes);
    double ms = now_ms() - t0;
    int ok = signature == RC_BENCH_SIGNATURE && nodes == RC_BENCH_NODES;
    printf("%s bench: %d positions, %llu nodes, signature 0x%016llx, %.0f ms, %.2f Mnps: %s\n", rc_engine_version(),
           RC_BENCH_POSITIONS, (unsigned long long)nodes, (unsigned long long)signature, ms, (double)nodes / ms / 1e3,
           ok ? "as expected" : "DIFFERENT from rc_engine_diag.h");
    return ok ? 0 : 1;
}

int main(int argc, char **argv) {
    if (argc > 1 && !strcmp(argv[1], "bench")) return bench();

    Session s = { 0 };
    s.engine = rc_engine_new(16);
    if (!s.engine) return 1;
    s.multipv = 1;
    s.fen = copy(START_FEN, strlen(START_FEN));

    char *line = NULL;
    size_t capacity = 0;
    ssize_t n;
    while ((n = getline(&line, &capacity, stdin)) > 0) {
        while (n > 0 && (line[n - 1] == '\n' || line[n - 1] == '\r' || line[n - 1] == ' ')) line[--n] = '\0';
        if (!strcmp(line, "quit")) break;
        if (!strcmp(line, "stop")) { stop_search(&s); continue; }
        if (!strcmp(line, "isready")) { puts("readyok"); fflush(stdout); continue; }
        wait_for_search(&s); /* everything else belongs between searches */

        if (!strcmp(line, "uci")) {
            printf("id name ReplayChess %s\nid author Naman Thanki (Chal), ReplayChess (fork)\n", rc_engine_version());
            puts("option name Hash type spin default 16 min 1 max 1024");
            puts("option name MultiPV type spin default 1 min 1 max 4");
            puts("uciok");
        } else if (!strcmp(line, "ucinewgame")) rc_engine_new_game(s.engine);
        else if (!strncmp(line, "setoption name MultiPV value ", 29)) {
            int v = atoi(line + 29);
            s.multipv = v < 1 ? 1 : v > 4 ? 4 : v;
        } else if (!strncmp(line, "setoption name Hash value ", 26)) {
            rc_engine *e = rc_engine_new(atoi(line + 26));
            if (e) { rc_engine_free(s.engine); s.engine = e; }
        } else if (!strncmp(line, "position ", 9)) set_position(&s, line + 9);
        else if (!strncmp(line, "go", 2)) go(&s, line);
        else if (!strcmp(line, "moves")) list_moves(&s);
        else if (!strcmp(line, "safe")) list_safe_moves(&s);
        else if (!strcmp(line, "eval")) {
            int eval = 0, r = rc_engine_raw_eval(s.engine, s.fen, &eval);
            if (r < 0) printf("error %d\n", r); else printf("eval %d\n", eval);
        } else if (!strncmp(line, "perft ", 6)) printf("perft %llu\n", (unsigned long long)rc_engine_perft(s.engine, s.fen, atoi(line + 6)));
        else if (!strcmp(line, "bench")) bench();
        fflush(stdout);
    }
    stop_search(&s);
    rc_engine_free(s.engine);
    free(line);
    free(s.fen);
    free(s.moves);
    return 0;
}
