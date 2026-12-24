package tech.playchess.replaychess.core.realtime.user

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.wire.text
import javax.inject.Inject
import javax.inject.Singleton

/**
 * What the server tells this member, on any screen. From the first use on, the app is connected while somebody is signed in and
 * the app is on the screen; the shell uses it for [toasts].
 */
@Singleton
class UserEvents @Inject internal constructor(private val hub: RealtimeHub, private val here: HandledHere) {
    private val all = MutableSharedFlow<UserEvent>(extraBufferCapacity = BUFFER)
    private val messages = MutableSharedFlow<UserToast>(extraBufferCapacity = BUFFER)

    /** Toasts that must not come twice, also when the server sends the event again. */
    private val shown = mutableSetOf<String>()

    /** Nothing is repeated for a new collector. For one kind: [of]. */
    val events: SharedFlow<UserEvent> = all.asSharedFlow()

    /** For the shell. */
    val toasts: SharedFlow<UserToast> = messages.asSharedFlow()

    /** Events may have been lost while the app was not connected: load again what depends on them. */
    val resync: SharedFlow<Unit> get() = hub.resync

    init {
        hub.listen(Listener())
        hub.hold(RealtimeHold.User)
    }

    /** Only the events of one kind: `userEvents.of<UserEvent.AnalysisDone>()`. */
    inline fun <reified T : UserEvent> of(): Flow<T> = events.filterIsInstance()

    private fun onUserEvent(event: UserEvent) {
        all.tryEmit(event)
        // The server must know of the membership before the member reaches a game.
        if (event is UserEvent.EntitlementChanged && event.entitlement.entitled) hub.scope.launch { hub.renewToken() }
        val handledHere = when (event) {
            is UserEvent.ChallengeAccepted -> here.hasChallenge(event.code)
            is UserEvent.ChallengeDeclined -> here.hasChallenge(event.code)
            else -> false
        }
        if (!handledHere) UserToast.of(event)?.let { show(it, once = event is UserEvent.MilestoneAwarded) }
    }

    private fun show(toast: UserToast?, once: Boolean = true) {
        if (toast != null && (shown.add(toast.id) || !once)) messages.tryEmit(toast)
    }

    private inner class Listener : RealtimeHub.Listener {
        override fun onEvent(name: String, payload: JsonObject) {
            when (name) {
                "queue:matched" -> if (!here.hasQueue) show(UserToast.matchedElsewhere(payload))
                "tournament:paired" -> if (!here.hasArena(payload.text("slug").orEmpty())) show(UserToast.paired(payload))
                "tournament:starting_soon" -> show(UserToast.startingSoon(payload))
                else -> UserEvent.decode(name, payload)?.let(::onUserEvent)
            }
        }

        override fun onSignedOut() = shown.clear()
    }

    private companion object {
        const val BUFFER = 256
    }
}
