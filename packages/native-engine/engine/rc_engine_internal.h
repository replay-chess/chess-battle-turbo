/* rc_engine_internal.h: what the UCI program and the tests need beyond the public interface. Not for the apps. */

#ifndef RC_ENGINE_INTERNAL_H
#define RC_ENGINE_INTERNAL_H

#include "include/rc_engine.h"
#include "include/rc_engine_diag.h"

typedef struct {
    uint64_t nodes;       /* 0 = no limit */
    int      movetime_ms; /* 0 = no limit */
    int      depth;       /* 1..63; 0 = 63 */
    int      multipv;     /* 1..4 */
} rc_limits;

/* rc_engine_search with a depth limit. */
int rc_engine_search_limits(rc_engine *, const char *start_fen, const char *moves, const rc_limits *, rc_line out[4]);

/* The legal moves after `moves`, in the engine's order; the count, or an RC_ERR_ value. `in_check` may be NULL. */
int rc_engine_legal_moves(rc_engine *, const char *start_fen, const char *moves, char out[256][6], int *in_check);

/* The legal moves after which the opponent has no mate in one: `allowsMateInOne` of the web's strength.ts is false. */
int rc_engine_safe_moves(rc_engine *, const char *start_fen, const char *moves, char out[256][6]);

/* Network evaluation for the side to move, in the network's own units, before the scale of rc_line.cp. */
int rc_engine_raw_eval(rc_engine *, const char *fen, int *eval);

#endif
