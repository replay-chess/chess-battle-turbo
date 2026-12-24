/*
   rc_engine.h: the chess engine of the ReplayChess apps, for bot games, hints and Practice.

   The engine is a fork of Chal (MIT licence, see LICENSE and NOTICE of packages/native-engine).

   Threads. An engine runs one search at a time. `rc_engine_search` blocks its caller, so call it off the main thread.
   `rc_engine_stop` may be called from any thread at any time while the engine exists. The other calls wait for a
   running search, so they are safe too, but only free an engine that no thread will use again. Engines do not share
   mutable state: when one hangs, leave it alone and make a new one.
*/

#ifndef RC_ENGINE_H
#define RC_ENGINE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct rc_engine rc_engine;

/*
   One line of the answer, best first.
     uci       the move, "e2e4" or "e7e8q"; castling is the king's move ("e1g1")
     has_mate  1 when `mate` counts, 0 when `cp` counts
     mate      moves to mate for the side to move: 3 = it mates in 3, -2 = it is mated in 2; 0 when has_mate is 0
     cp        centipawns for the side to move, on the scale of the web's Stockfish; 0 when has_mate is 1
     depth     the search depth in half-moves of this line (0 = the budget was too small to search)
*/
typedef struct { char uci[6]; int has_mate; int mate; int cp; int depth; } rc_line;

/* Error results of rc_engine_search. */
enum {
    RC_ERR_ARGUMENT = -1, /* a null pointer, multipv outside 1..4, or a negative time */
    RC_ERR_FEN      = -2, /* start_fen cannot be read, or no search can run on it */
    RC_ERR_MOVES    = -3  /* moves holds an illegal or unreadable move */
};

/* hash_mb is the size of the transposition table (1..1024; the apps use 16). NULL when there is no memory. */
rc_engine *rc_engine_new(int hash_mb);

/* Stops a running search, waits for it, and frees the engine. NULL is fine. */
void       rc_engine_free(rc_engine *);

/* Forgets everything learned so far. Call it before the first search of another game. */
void       rc_engine_new_game(rc_engine *);

/* start_fen + moves ("e2e4 e7e5"); nodes 0 = no limit; movetime_ms 0 = no limit; multipv 1..4.
   Returns the number of lines written (0 = no legal move, <0 = error). Blocking: call it off the main thread.
   `moves` may be NULL or empty. Always give the whole game: the engine needs it to see repetitions. The search never
   visits more than `nodes` nodes, and with a node limit alone the answer is the same on every device. */
int        rc_engine_search(rc_engine *, const char *start_fen, const char *moves,
                            uint64_t nodes, int movetime_ms, int multipv, rc_line out[4]);

/* Ends the running search, which then returns its best lines so far. Without a running search it does nothing: it
   does not cancel a search that starts later. */
void       rc_engine_stop(rc_engine *);   /* safe from any thread */

#ifdef __cplusplus
}
#endif

#endif
