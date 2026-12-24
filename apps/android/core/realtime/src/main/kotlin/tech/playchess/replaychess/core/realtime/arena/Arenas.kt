package tech.playchess.replaychess.core.realtime.arena

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume

/** The answer to "Find Match". */
sealed interface FindResult {
    data object Searching : FindResult

    /** [code]: see [SocketErrorCode], or `not_connected`, or `timeout`. [gameRef]: the game that has to be finished first. */
    data class Refused(
        val code: String,
        val reason: String? = null,
        val gameRef: String? = null,
        val retryAfterMillis: Long? = null,
    ) : FindResult
}

/**
 * The arenas of this member: who is searching where, and who was paired (port of `arenaStore.ts` and `useTournamentRoom.ts`).
 * It lives as long as the app, so a search goes on while the member looks at another screen.
 */
@Singleton
class Arenas @Inject internal constructor(
    private val hub: RealtimeHub,
    private val clock: ServerClock,
    private val here: HandledHere,
) {
    private val scope get() = hub.scope
    private val entries = MutableStateFlow(emptyMap<String, ArenaPairing>())

    /** The open rooms. Each one looks after the search in its arena when the connection comes back. */
    internal val rooms = mutableSetOf<ArenaRoom>()

    /** The connection that a search needs, also when the arena is not on the screen. */
    private var hold: AutoCloseable? = null

    init {
        hub.listen(
            object : RealtimeHub.Listener {
                override fun onConnected() = searchOn()

                override fun onEvent(name: String, payload: JsonObject) = this@Arenas.onEvent(name, payload)

                override fun onSignedOut() {
                    entries.value = emptyMap()
                    holdWhileSearching()
                }
            },
        )
        scope.launch { hub.foreground.drop(1).collect { if (!it) onBackground() } }
    }

    /** What the pairing card of the arena [slug] shows. */
    fun pairing(slug: String): Flow<ArenaPairing> = entries.map { it[slug] ?: ArenaPairing() }.distinctUntilChanged()

    fun pairingNow(slug: String): ArenaPairing = entries.value[slug] ?: ArenaPairing()

    /** Every arena in which the member searches, is paired or plays. */
    val pairings: StateFlow<Map<String, ArenaPairing>> = entries.asStateFlow()

    /**
     * Watches the arena for its screen, or with [strip] for the line above a game. Close it when the screen goes away.
     *
     * @param myRef the reference of the signed-in player
     */
    fun open(slug: String, myRef: String?, strip: Boolean = false): ArenaRoom =
        ArenaRoom(slug, myRef, strip, this, hub, clock, here)

    /** "Find Match". The card shows the search at once. */
    suspend fun findMatch(slug: String): FindResult = suspendCancellableCoroutine { waiting ->
        scope.launch {
            dispatch(slug, PairingAction.Find(clock.nowMillis()))
            find(slug, again = false) { if (waiting.isActive) waiting.resume(it) }
        }
    }

    fun cancelSearch(slug: String) {
        scope.launch {
            dispatch(slug, PairingAction.Cancel)
            hub.request("tournament:cancel_search", json("slug" to slug))
        }
    }

    /** The viewer opened this game of the arena. */
    fun openedGame(slug: String, gameRef: String) {
        scope.launch { dispatch(slug, PairingAction.InGame(gameRef)) }
    }

    /** The viewer's game of the arena is over. */
    fun gameEnded(slug: String) {
        scope.launch { dispatch(slug, PairingAction.GameEnded) }
    }

    fun dismissBanner(slug: String) {
        scope.launch { dispatch(slug, PairingAction.DismissBanner) }
    }

    /** [again]: after a reconnect, so the timer on the card keeps counting. */
    internal fun find(slug: String, again: Boolean, onResult: (FindResult) -> Unit = {}) {
        hub.request("tournament:find_match", json("slug" to slug)) { answer ->
            when (answer) {
                is CommandResult.Ok -> {
                    dispatch(slug, PairingAction.Found(answer.payload.number("since") ?: clock.nowMillis(), keepSince = again))
                    onResult(FindResult.Searching)
                }
                is CommandResult.Failed -> {
                    // When the connection broke, the next one searches again: see ArenaRoom.
                    if (!(again && answer.code == CommandResult.NOT_CONNECTED)) dispatch(slug, PairingAction.FindFailed)
                    val fields = answer.payload
                    onResult(
                        FindResult.Refused(
                            answer.code,
                            reason = fields?.text("reason"),
                            gameRef = fields?.text("gameRef"),
                            retryAfterMillis = fields?.number("retryAfterMs"),
                        ),
                    )
                }
            }
        }
    }

    internal fun dispatch(slug: String, action: PairingAction) {
        entries.update { all -> all + (slug to reducePairing(all[slug] ?: ArenaPairing(), action)) }
        holdWhileSearching()
    }

    private fun holdWhileSearching() {
        val isSearching = entries.value.values.any { it.state == PairingState.Searching }
        if (isSearching && hold == null) {
            hold = hub.hold(RealtimeHold.ArenaSearch)
        } else if (!isSearching) {
            hold?.close()
            hold = null
        }
    }

    /** The server forgets a player who was away for ten seconds. */
    private fun searchOn() {
        for ((slug, entry) in entries.value) {
            val isAlone = rooms.none { it.slug == slug }
            if (isAlone && entry.state == PairingState.Searching && !entry.pending) find(slug, again = true)
        }
    }

    private fun onEvent(name: String, payload: JsonObject) {
        val slug = payload.text("slug") ?: return
        when (name) {
            "tournament:paired" -> payload.decode(PairedEvent.serializer())?.let {
                val at = it.at ?: clock.nowMillis()
                dispatch(slug, PairingAction.Paired(it.gameRef, it.color, it.opponent, it.positionLabel, at))
            }
            "tournament:search_ended" -> SearchEnd.entries.firstOrNull { it.key == payload.text("reason") }?.let {
                dispatch(slug, PairingAction.SearchEnded(it))
            }
        }
    }

    /** A game that starts while nobody looks is a lost game: stop searching and say so later (`03` section 20). */
    private fun onBackground() {
        for ((slug, entry) in entries.value) {
            if (entry.state != PairingState.Searching) continue
            hub.request("tournament:cancel_search", json("slug" to slug), CANCEL_WAIT) {
                dispatch(slug, PairingAction.SearchEnded(SearchEnd.LeftApp))
            }
        }
    }

    private companion object {
        const val CANCEL_WAIT = 2_000L
    }
}
