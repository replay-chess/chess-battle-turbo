/*
   rc_engine_diag.h: version and self-test of the engine. The apps use `rc_engine_version` (support, and the check that
   the strength table belongs to this engine); the rest is for tests on the device.
*/

#ifndef RC_ENGINE_DIAG_H
#define RC_ENGINE_DIAG_H

#include <stdint.h>
#include "rc_engine.h"

#ifdef __cplusplus
extern "C" {
#endif

/* "chal-2.0.0-rc1". Changes whenever the engine can play differently; ladder-native.json carries the same string. */
const char *rc_engine_version(void);

/* The nodes that the last search of this engine visited. Do not call it during a search. */
uint64_t rc_engine_last_nodes(const rc_engine *);

/* Leaf count of the move tree, or 0 when the position cannot be read (depth 0..20). */
uint64_t rc_engine_perft(rc_engine *, const char *fen, int depth);

/* The signature of RC_BENCH_POSITIONS fixed searches: every move, score, depth and node count goes into it, so two
   builds that agree on it play the same moves. It must be RC_BENCH_SIGNATURE on iOS, Android and the Mac. `nodes`
   (may be NULL) gets the total node count, RC_BENCH_NODES. Uses its own 16 MB engine; 0 when there is no memory. */
uint64_t rc_engine_bench(uint64_t *nodes);

#define RC_BENCH_POSITIONS 100
#define RC_BENCH_NODES     1036150ull
#define RC_BENCH_SIGNATURE 0x456e7dac30123319ull

#ifdef __cplusplus
}
#endif

#endif
