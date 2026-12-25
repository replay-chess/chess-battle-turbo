package tech.playchess.replaychess.core.realtime.user

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.json
import tech.playchess.replaychess.core.realtime.wire.text
import javax.inject.Inject
import javax.inject.Singleton

@Serializable
data class PlayerPresence(val userRef: String, val online: Boolean = false, val activity: Activity? = null) {
    /** [kind] is `game`. [label] is ready to print: "Blitz 5+3". Offer "Watch live" when [spectatable]. */
    @Serializable
    data class Activity(val kind: String = "", val gameRef: String, val label: String = "", val spectatable: Boolean = false)
}

/** Whether another player is online: the green dot on a profile (`10` section 10). */
@Singleton
class Presence @Inject internal constructor(private val hub: RealtimeHub) {
    /**
     * Null while it is not known: the app is not connected, or the ticket is not good. Show nothing then, not "offline".
     *
     * @param ticket asks `GET /api/players/{username}/me` for a new `presenceTicket`; one is good for ten minutes. Null: this
     * player may not be watched.
     */
    fun watch(userRef: String, ticket: suspend () -> String?): Flow<PlayerPresence?> = callbackFlow {
        var watching: Job? = null

        /** Runs on the one thread of the socket, so an event never comes before the answer it belongs after. */
        fun start() {
            watching?.cancel()
            watching = hub.scope.launch {
                while (true) {
                    val current = ticket() ?: break
                    val target = json("userRef" to userRef, "ticket" to current)
                    hub.request("presence:watch", json("targets" to JsonArray(listOf(target)))) { answer ->
                        if (answer is CommandResult.Ok) trySend(answer.payload.stateOf(userRef))
                    }
                    delay(TICKET_LIFE)
                }
            }
        }

        val subscription = hub.listen(
            object : RealtimeHub.Listener {
                override fun onStatus(status: RealtimeStatus) {
                    if (status == RealtimeStatus.Live) return
                    watching?.cancel()
                    trySend(null)
                }

                override fun onConnected() = start()

                override fun onEvent(name: String, payload: JsonObject) {
                    if (name == "presence:state" && payload.text("userRef") == userRef) {
                        payload.decode(PlayerPresence.serializer())?.let(::trySend)
                    }
                }
            },
        )
        val hold = hub.hold(RealtimeHold.User)
        trySend(null)
        hub.scope.launch { if (hub.status.value == RealtimeStatus.Live && watching == null) start() }
        awaitClose {
            subscription.close()
            hub.scope.launch {
                watching?.cancel()
                hub.request("presence:unwatch", json("userRefs" to JsonArray(listOf(JsonPrimitive(userRef)))))
                hold.close()
            }
        }
    }.distinctUntilChanged()

    private companion object {
        /** One minute before the ticket ends. */
        const val TICKET_LIFE = 9 * 60_000L

        /** Null: the server dropped the ticket. */
        fun JsonObject.stateOf(userRef: String): PlayerPresence? = (this["states"] as? JsonArray).orEmpty()
            .firstNotNullOfOrNull { state -> (state as? JsonObject)?.takeIf { it.text("userRef") == userRef } }
            ?.decode(PlayerPresence.serializer())
    }
}
