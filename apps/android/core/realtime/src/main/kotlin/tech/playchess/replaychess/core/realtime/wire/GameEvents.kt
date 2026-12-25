package tech.playchess.replaychess.core.realtime.wire

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.FirstMove
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameFrozen
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.QueuedAnalysis
import tech.playchess.replaychess.core.data.model.RatingChange
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.StudyPhase

/** An event of a game room (`03` section 7). */
sealed interface GameEvent {
    /** Null for the events that carry none: they always apply. */
    val seq: Int?

    data class Snapshot(val state: GameSnapshot) : GameEvent {
        override val seq: Int? get() = null
    }

    @Serializable
    data class Phase(
        override val seq: Int,
        val phase: GameTurnPhase,
        val study: StudyPhase? = null,
        val firstMove: FirstMove? = null,
        val clocks: GameClocks,
    ) : GameEvent

    @Serializable
    data class StudyReady(override val seq: Int, val side: Side) : GameEvent

    @Serializable
    data class MoveApplied(
        override val seq: Int,
        /** Absolute ply after the move. */
        val ply: Int,
        val uci: String,
        val san: String = "",
        val by: Side,
        val clocks: GameClocks,
        val check: Boolean = false,
        val premove: Boolean = false,
        val drawOfferCleared: Boolean = false,
    ) : GameEvent

    @Serializable
    data class ClockSync(override val seq: Int, val clocks: GameClocks, val frozen: GameFrozen? = null) : GameEvent

    @Serializable
    data class Presence(
        override val seq: Int,
        val side: Side,
        val online: Boolean,
        val graceEndsAt: Long? = null,
    ) : GameEvent

    @Serializable
    data class DrawOffered(override val seq: Int, val by: Side) : GameEvent

    /** [by] declined; the other side may offer again at [canOfferAtPly]. */
    @Serializable
    data class DrawDeclined(
        override val seq: Int,
        val by: Side,
        val canOfferAtPly: Int,
        /** Declined by making a move. */
        val implicit: Boolean = false,
    ) : GameEvent

    @Serializable
    data class DrawCancelled(override val seq: Int) : GameEvent

    @Serializable
    data class Ended(
        override val seq: Int,
        val winner: Side? = null,
        val method: EndMethod,
        val ply: Int,
        val endedAt: Long,
        val finalFen: String = "",
        val clocks: GameClocks,
        val rated: Boolean = false,
        /** `w`, `b`, `timeout`, `stale` or `no_show`. */
        val abortedBy: String? = null,
        val abortReason: String? = null,
    ) : GameEvent

    /** The game is saved: ratings, arena points and whether a review is on its way. */
    @Serializable
    data class Result(
        override val seq: Int,
        /** Null for a casual game. */
        val ratings: Sides<RatingChange>? = null,
        val tournament: TournamentScore? = null,
        /** Skipped: too short, or cancelled. */
        val review: QueuedAnalysis? = null,
    ) : GameEvent

    @Serializable
    data class RematchOffered(
        override val seq: Int,
        val by: Side,
        val expiresAt: Long? = null,
        /** The colour the receiver would have. */
        val youPlay: Side? = null,
    ) : GameEvent

    @Serializable
    data class RematchDeclined(override val seq: Int, val by: Side) : GameEvent

    @Serializable
    data class RematchCancelled(override val seq: Int, val by: Side) : GameEvent

    /** [reason] is `timeout` or `left`. */
    @Serializable
    data class RematchExpired(override val seq: Int, val by: Side, val reason: String = "timeout") : GameEvent

    @Serializable
    data class RematchStarted(override val seq: Int, val newRef: String) : GameEvent

    @Serializable
    data class Spectators(val count: Int) : GameEvent {
        override val seq: Int? get() = null
    }

    @Serializable
    data class Error(val code: String = "internal", val message: String = "") : GameEvent {
        override val seq: Int? get() = null
    }

    /** The clocks stand still from [restartAt] until both players are back. */
    @Serializable
    data class Restarting(val restartAt: Long, val resumes: Boolean = true) : GameEvent {
        override val seq: Int? get() = null
    }

    companion object {
        const val RESTARTING = "server:restarting"

        /** Every event name of a game room. */
        val names: Set<String> get() = readers.keys

        /** Null for an event this version does not know or cannot read. */
        fun decode(name: String, payload: JsonObject): GameEvent? =
            try {
                readers[name]?.invoke(payload)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }

        private val readers: Map<String, (JsonObject) -> GameEvent> = mapOf(
            "game:snapshot" to { Snapshot(RcJson.decodeFromJsonElement(GameSnapshot.serializer(), it)) },
            "game:phase" to reader(Phase.serializer()),
            "study:ready" to reader(StudyReady.serializer()),
            "move:applied" to reader(MoveApplied.serializer()),
            "clock:sync" to reader(ClockSync.serializer()),
            "presence:update" to reader(Presence.serializer()),
            "draw:offered" to reader(DrawOffered.serializer()),
            "draw:declined" to reader(DrawDeclined.serializer()),
            "draw:cancelled" to reader(DrawCancelled.serializer()),
            "game:ended" to reader(Ended.serializer()),
            "game:result" to reader(Result.serializer()),
            "rematch:offered" to reader(RematchOffered.serializer()),
            "rematch:declined" to reader(RematchDeclined.serializer()),
            "rematch:cancelled" to reader(RematchCancelled.serializer()),
            "rematch:expired" to reader(RematchExpired.serializer()),
            "rematch:started" to reader(RematchStarted.serializer()),
            "spectators:update" to reader(Spectators.serializer()),
            "game:error" to reader(Error.serializer()),
            RESTARTING to reader(Restarting.serializer()),
        )

        private fun <T : GameEvent> reader(serializer: KSerializer<T>): (JsonObject) -> GameEvent =
            { RcJson.decodeFromJsonElement(serializer, it) }
    }
}

/** What a tournament game scored for both sides. */
@Serializable
data class TournamentScore(
    val sides: Sides<TournamentSideScore>,
    val of: Int = 0,
    val endsAt: Long = 0,
    val arenaClosed: Boolean = false,
)

@Serializable
data class TournamentSideScore(val points: Int, val fire: Boolean = false, val rank: Int? = null)
