package tech.playchess.replaychess.core.realtime.arena

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.user.HandledHere
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.text
import kotlin.random.Random

/**
 * The room of one arena. The screen loads the lists over HTTP and keeps them right with [events]:
 *
 * - [ArenaEvent.StandingsDelta]: `standings.after(event)`, `me.after(event, myRef)`
 * - [ArenaEvent.PlayerJoined] and [ArenaEvent.PlayerLeft]: `participants.after(event)`, `me.after(event, …)`
 * - [ArenaEvent.Connected]: compare the version of the standings and load them again when it is another one
 */
class ArenaRoom internal constructor(
    val slug: String,
    private val myRef: String?,
    /** Only the line above a game: no players and no top board. */
    private val strip: Boolean,
    private val arenas: Arenas,
    private val hub: RealtimeHub,
    private val clock: ServerClock,
    private val here: HandledHere,
    private val random: Random = Random.Default,
) : AutoCloseable {
    private val scope get() = hub.scope
    private val states = MutableStateFlow(ArenaLive())
    private val messages = Channel<ArenaEvent>(Channel.UNLIMITED)
    private val visible = MutableStateFlow(!strip)
    private var isClosed = false
    private var hold: AutoCloseable? = null
    private var subscription: AutoCloseable? = null
    private var marker: AutoCloseable? = null
    private val jobs = mutableListOf<Job>()

    val live: StateFlow<ArenaLive> = states.asStateFlow()

    /** For one collector. Nothing gets lost while nobody listens. */
    val events: Flow<ArenaEvent> = messages.receiveAsFlow()

    init {
        scope.launch {
            if (isClosed) return@launch
            subscription = hub.listen(Listener())
            hold = hub.hold(RealtimeHold.Lobby)
            arenas.rooms += this@ArenaRoom
            jobs += scope.launch { visible.collect(::mark) }
            if (!strip) jobs += scope.launch { openGameInTime() }
            if (hub.status.value == RealtimeStatus.Live) watch()
        }
    }

    /**
     * Say no while another screen covers the arena. A visible arena opens the viewer's game by itself, and no message about it
     * slides in from above.
     */
    fun setVisible(isVisible: Boolean) {
        if (!strip) visible.value = isVisible
    }

    override fun close() {
        scope.launch {
            if (isClosed) return@launch
            isClosed = true
            arenas.rooms -= this@ArenaRoom
            subscription?.close()
            marker?.close()
            jobs.forEach(Job::cancel)
            // The arena and the line above its game share one place in the room.
            if (arenas.rooms.none { it.slug == slug }) hub.request("tournament:unwatch", json("slug" to slug))
            hold?.close()
            messages.close()
        }
    }

    private fun mark(isVisible: Boolean) {
        marker?.close()
        marker = if (isVisible) here.arena(slug) else null
    }

    private suspend fun openGameInTime() {
        var opened: String? = null
        combine(arenas.pairing(slug), visible, hub.foreground) { pairing, visible, foreground ->
            pairing to (visible && foreground)
        }.distinctUntilChanged().collectLatest { (pairing, isVisible) ->
            val ref = pairing.gameRef
            if (pairing.state != PairingState.Matched || !isVisible || ref == null || ref == opened) return@collectLatest
            delay(pairing.countdown(clock.nowMillis()))
            opened = ref
            messages.trySend(ArenaEvent.OpenGame(ref))
        }
    }

    private fun watch() {
        hub.request("tournament:watch", json("slug" to slug)) { answer ->
            if (isClosed) return@request
            when (answer) {
                is CommandResult.Ok -> onWatched(WatchAnswer(answer.payload))
                is CommandResult.Failed -> if (answer.code == SocketErrorCode.NOT_FOUND) messages.trySend(ArenaEvent.Unknown)
            }
        }
    }

    private fun onWatched(answer: WatchAnswer) {
        states.update { it.copy(topBoard = answer.topBoard, isKnown = true, liveGames = answer.liveCount) }
        val searchAgain = arenas.pairingNow(slug).needsNewSearch(answer.me)
        arenas.dispatch(slug, PairingAction.Watched(answer.me))
        if (searchAgain) arenas.find(slug, again = true)
        // After a restart of the server everybody is back at once: spread what they load.
        jobs += scope.launch {
            delay(random.nextLong(LOAD_SPREAD))
            messages.trySend(ArenaEvent.Connected(answer.standingsVersion))
        }
    }

    private fun onEvent(event: ArenaEvent) {
        when (event) {
            is ArenaEvent.PlayerJoined -> event.player.ref?.let { ref ->
                val at = if (event.at > 0) event.at else clock.nowMillis()
                states.update { live -> live.copy(justJoined = live.justJoined.filterValues { at - it < ArenaLive.JUST_JOINED } + (ref to at)) }
            }
            is ArenaEvent.Updated -> if (event.delayed && event.startsAt != null) states.update { it.copy(delayedTo = event.startsAt) }
            is ArenaEvent.GameStarted -> {
                states.update { it.copy(liveGames = event.liveCount) }
                if (myRef != null && (myRef == event.whiteRef || myRef == event.blackRef)) {
                    arenas.dispatch(slug, PairingAction.InGame(event.gameRef, reported = true))
                }
            }
            is ArenaEvent.GameEnded -> {
                states.update { it.copy(liveGames = event.liveCount) }
                if (arenas.pairingNow(slug).gameRef == event.gameRef) arenas.dispatch(slug, PairingAction.GameEnded)
            }
            is ArenaEvent.Cancelled -> arenas.dispatch(slug, PairingAction.SearchEnded(SearchEnd.Cancelled))
            else -> Unit
        }
        messages.trySend(event)
    }

    private inner class Listener : RealtimeHub.Listener {
        override fun onConnected() = watch()

        override fun onEvent(name: String, payload: JsonObject) {
            if (!name.startsWith(PREFIX) || payload.text("slug") != slug) return
            if (strip && name !in STRIP_EVENTS) return
            if (name == TOP_BOARD) {
                val board = topBoardOf(payload)
                states.update { it.copy(topBoard = board, isKnown = true, liveGames = liveCountOf(payload) ?: it.liveGames) }
            } else {
                ArenaEvent.decode(name, payload)?.let(::onEvent)
            }
        }
    }

    private companion object {
        const val PREFIX = "tournament:"
        const val TOP_BOARD = "tournament:top_board"
        val STRIP_EVENTS = setOf("tournament:standings_delta", "tournament:ending_soon", "tournament:ended")
        const val LOAD_SPREAD = 2_000L
    }
}
