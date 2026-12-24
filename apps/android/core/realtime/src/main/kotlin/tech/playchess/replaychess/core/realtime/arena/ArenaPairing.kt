package tech.playchess.replaychess.core.realtime.arena

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.Person

// The pairing card of an arena (`10` section 8.5), a port of apps/web/features/tournaments/arenaStore.ts:
//
//   Idle --find--> Searching --paired--> Matched --game opens--> InGame --end--> Idle
//     ^               |                     (opens by itself after 5 seconds)
//     +---cancelled, refused or ended-------+

enum class PairingState { Idle, Searching, Matched, InGame }

/** Why a search ended without a game (`tournament:search_ended`). */
enum class SearchEnd(val key: String) {
    /** The arena is over. */
    Ended("ended"),
    Cancelled("cancelled"),

    /** The host took the player out. */
    Removed("removed"),

    /** Another device of the member searches now. */
    Moved("moved"),
    Maintenance("maintenance"),

    /** Only on the phone: the app went to the background, where nobody could play the game. */
    LeftApp("left_app"),
    ;

    /** The pairing card tells the member. */
    val hasBanner: Boolean get() = this != Cancelled && this != Maintenance
}

data class ArenaPairing(
    val state: PairingState = PairingState.Idle,
    /** Server time. [PairingState.Searching]: when the search began. [PairingState.Matched]: the same, for the statistics. */
    val since: Long? = null,
    /** The card shows the search already, but the server has not answered yet. */
    val pending: Boolean = false,
    val gameRef: String? = null,
    val color: Side? = null,
    val opponent: Person? = null,
    val positionLabel: String? = null,
    /** Server time at which the game opens by itself. */
    val opensAt: Long? = null,
    /** Why the last search ended, until the next one. */
    val banner: SearchEnd? = null,
) {
    /** The count of the match card at [now] on the server clock. */
    fun countdown(now: Long): Long = if (opensAt == null) 0 else maxOf(0, opensAt - now)

    /** Only when the arena is on the screen. */
    fun opensNow(now: Long, visible: Boolean): Boolean =
        state == PairingState.Matched && opensAt != null && visible && now >= opensAt

    /**
     * After a reconnect: this phone is still searching, but the server was restarted and knows nothing of it.
     *
     * @param me what the server says about the viewer; null: not a participant
     */
    fun needsNewSearch(me: ArenaViewer?): Boolean =
        state == PairingState.Searching && !pending && me != null && me.searching == null && me.inGameRef == null

    companion object {
        /** The match card is shown for this long before the game opens. */
        const val OPENS_AFTER = 5_000L
    }
}

/** What `tournament:watch` says about the viewer. */
@Serializable
data class ArenaViewer(val searching: Search? = null, val inGameRef: String? = null) {
    @Serializable
    data class Search(val since: Long)
}

/** Times are on the server clock. */
sealed interface PairingAction {
    /** "Find Match": the card shows the search at once. */
    data class Find(val now: Long) : PairingAction

    /** [keepSince]: a search that goes on after a reconnect; the timer keeps counting. */
    data class Found(val since: Long, val keepSince: Boolean = false) : PairingAction

    /** Refused, no answer or no connection. */
    data object FindFailed : PairingAction
    data object Cancel : PairingAction
    data class Paired(
        val gameRef: String,
        val color: Side,
        val opponent: Person,
        val positionLabel: String,
        val at: Long,
    ) : PairingAction
    data class SearchEnded(val reason: SearchEnd) : PairingAction

    /**
     * The viewer is in this game. [reported]: only the server says so; then the match card of the same game finishes its
     * count.
     */
    data class InGame(val gameRef: String, val reported: Boolean = false) : PairingAction
    data object GameEnded : PairingAction

    /** The answer to `tournament:watch`. */
    data class Watched(val me: ArenaViewer?) : PairingAction
    data object DismissBanner : PairingAction
}

fun reducePairing(entry: ArenaPairing, action: PairingAction): ArenaPairing = when (action) {
    is PairingAction.Find -> if (entry.state == PairingState.Searching || entry.state == PairingState.InGame) {
        entry
    } else {
        ArenaPairing(PairingState.Searching, since = action.now, pending = true)
    }
    is PairingAction.Found -> if (entry.state == PairingState.Searching) {
        entry.copy(pending = false, since = entry.since?.takeIf { action.keepSince } ?: action.since)
    } else {
        entry
    }
    PairingAction.FindFailed -> if (entry.state == PairingState.Searching) ArenaPairing() else entry
    PairingAction.Cancel -> if (entry.state == PairingState.Searching || entry.state == PairingState.Matched) ArenaPairing() else entry
    is PairingAction.Paired -> ArenaPairing(
        PairingState.Matched,
        since = entry.since.takeIf { entry.state == PairingState.Searching },
        gameRef = action.gameRef,
        color = action.color,
        opponent = action.opponent,
        positionLabel = action.positionLabel,
        opensAt = action.at + ArenaPairing.OPENS_AFTER,
    )
    is PairingAction.SearchEnded -> if (entry.state == PairingState.Searching) {
        ArenaPairing(banner = action.reason.takeIf { it.hasBanner })
    } else {
        entry
    }
    is PairingAction.InGame -> if (action.reported && entry.state == PairingState.Matched && entry.gameRef == action.gameRef) {
        entry
    } else {
        val isSame = entry.gameRef == action.gameRef
        ArenaPairing(
            PairingState.InGame,
            gameRef = action.gameRef,
            color = entry.color.takeIf { isSame },
            opponent = entry.opponent.takeIf { isSame },
        )
    }
    PairingAction.GameEnded -> if (entry.state == PairingState.InGame || entry.state == PairingState.Matched) ArenaPairing() else entry
    is PairingAction.Watched -> watched(entry, action.me)
    PairingAction.DismissBanner -> entry.copy(banner = null)
}

private fun watched(entry: ArenaPairing, me: ArenaViewer?): ArenaPairing {
    val search = me?.searching
    val game = me?.inGameRef
    return when {
        me == null -> if (entry.state == PairingState.Searching) ArenaPairing() else entry
        game != null -> if (entry.state == PairingState.InGame && entry.gameRef == game) {
            entry
        } else {
            reducePairing(entry, PairingAction.InGame(game, reported = true))
        }
        // Another device searches, or this one did before the app was started again.
        search != null -> entry.copy(state = PairingState.Searching, since = search.since, pending = false, banner = null)
        else -> if (entry.state == PairingState.InGame) ArenaPairing() else entry
    }
}
