package tech.playchess.replaychess.core.realtime.arena

import tech.playchess.replaychess.core.data.model.MyTournament
import tech.playchess.replaychess.core.data.model.Participant
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.Standings
import tech.playchess.replaychess.core.data.model.isoTime

// What the events of an arena change in the lists that were loaded over HTTP: a port of
// apps/web/features/tournaments/standings.ts and of `patchParticipants`. The server sends the new places with every change, so
// the app never sorts and never breaks a tie by itself.

/** What to do with a `tournament:standings_delta`. */
sealed interface StandingsUpdate {
    /** Older than what is on the screen, or nothing is loaded yet. */
    data object Ignore : StandingsUpdate

    /** Something in between was missed: load the first page again with `minVersion`. */
    data class Refetch(val minVersion: Int) : StandingsUpdate

    data class Apply(val standings: Standings) : StandingsUpdate
}

/** [Standings.rows] are the loaded rows from the first place on, over all pages. */
fun Standings?.after(delta: ArenaEvent.StandingsDelta): StandingsUpdate {
    if (this == null) return StandingsUpdate.Ignore
    if (delta.version <= version) return StandingsUpdate.Ignore
    if (delta.version > version + 1) return StandingsUpdate.Refetch(delta.version)
    // When every player is loaded, one who has just finished a first game is new in the list; else the list keeps its length.
    val length = if (rows.size >= total) maxOf(rows.size, delta.of) else rows.size
    val changed = delta.rows.sortedBy { it.rank }
    val next = rows.filterTo(mutableListOf()) { row -> changed.none { it.isSamePlayer(row) } }
    for (row in changed) {
        if (row.rank <= length) next.add(minOf(row.rank - 1, next.size), row)
    }
    val numbered = next.take(length).mapIndexed { index, row -> if (row.rank == index + 1) row else row.copy(rank = index + 1) }
    return StandingsUpdate.Apply(Standings(delta.version, delta.of, numbered))
}

private fun StandingRow.isSamePlayer(other: StandingRow) = player.ref != null && player.ref == other.player.ref

/**
 * The place of a player who is not among the [changed] rows: one better when somebody fell behind, one worse when somebody
 * passed. A player without a previous place comes from below.
 */
fun shiftRank(myRank: Int?, myRef: String?, changed: List<StandingRow>): Int? {
    changed.firstOrNull { myRef != null && it.player.ref == myRef }?.let { return it.rank }
    if (myRank == null) return null
    var next: Int = myRank
    for (row in changed) {
        val before = row.prevRank ?: Int.MAX_VALUE
        if (before < myRank && row.rank >= myRank) next-- else if (before > myRank && row.rank <= myRank) next++
    }
    return maxOf(1, next)
}

/** The viewer's own place after the event. Call it unless the [StandingsUpdate] is [StandingsUpdate.Ignore]. */
fun MyTournament.after(delta: ArenaEvent.StandingsDelta, myRef: String?): MyTournament {
    val mine = row ?: return this
    val own = delta.rows.firstOrNull { myRef != null && it.player.ref == myRef }
    return copy(of = delta.of, row = own ?: mine.copy(rank = shiftRank(mine.rank, myRef, delta.rows) ?: mine.rank))
}

/**
 * The loaded part of the lobby's list after somebody joined or left. A seed is the place by rating: everybody from there on
 * moves by one.
 */
fun List<Participant>.after(event: ArenaEvent.PlayerJoined): List<Participant> {
    if (any { it.player.ref != null && it.player.ref == event.player.ref }) return this
    val joined = Participant(event.player, event.seed, isoTime(event.at))
    return (map { if (it.seed >= event.seed) it.copy(seed = it.seed + 1) else it } + joined).sortedBy { it.seed }
}

fun List<Participant>.after(event: ArenaEvent.PlayerLeft): List<Participant> {
    val gone = firstOrNull { it.player.ref == event.playerRef } ?: return this
    return (this - gone).map { if (it.seed > gone.seed) it.copy(seed = it.seed - 1) else it }
}

/** "Seed 7 of 24" of the viewer after another player joined. */
fun MyTournament.after(event: ArenaEvent.PlayerJoined, myRef: String?): MyTournament {
    val mine = seed
    val isPassed = mine != null && mine >= event.seed && (myRef == null || event.player.ref != myRef)
    return copy(of = event.count, seed = if (isPassed) mine + 1 else mine)
}

/** [before]: the list before the event; it knows the seed of the player who left. */
fun MyTournament.after(event: ArenaEvent.PlayerLeft, myRef: String?, before: List<Participant>): MyTournament {
    val mine = seed
    val gone = before.firstOrNull { it.player.ref == event.playerRef }?.seed
    val movesUp = mine != null && gone != null && mine > gone && event.playerRef != myRef
    return copy(of = event.count, seed = if (movesUp) mine - 1 else mine)
}
