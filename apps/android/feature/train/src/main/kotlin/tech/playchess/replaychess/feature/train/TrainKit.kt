package tech.playchess.replaychess.feature.train

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import javax.inject.Inject

/** What both runners need of the app. */
internal class TrainKit @Inject constructor(
    val api: ApiClient,
    val outbox: Outbox,
    val session: SessionStore,
    val analytics: Analytics,
    val clock: ServerClock,
    val sounds: SoundPlayer,
    val haptics: Haptics,
    val system: SystemStatus,
    /** For what must reach the server also when the person leaves right after the tap. */
    @AppScope private val appScope: CoroutineScope,
) {
    fun sendAnyway(request: ApiRequest<*>, onFailure: () -> Unit = {}) {
        appScope.launch {
            try {
                api.send(request)
            } catch (_: ApiException) {
                onFailure()
            }
        }
    }

    fun sound(move: PlayedMove, byOpponent: Boolean = false) = sounds.play(
        when {
            move.move.isCheck -> SoundCue.Check
            move.move.promotion != null -> SoundCue.Promote
            move.move.castling != null -> SoundCue.Castle
            move.move.isCapture -> SoundCue.Capture
            else -> SoundCue.Move
        },
        byOpponent,
    )

    fun rightMove(move: PlayedMove?, isLast: Boolean) {
        move?.let(::sound)
        haptics.perform(if (isLast) HapticCue.AnswerCorrect else HapticCue.MoveLanded)
    }

    fun wrongMove() {
        sounds.play(SoundCue.Illegal)
        haptics.perform(HapticCue.AnswerWrong)
    }
}

/** What a runner says in passing. */
internal sealed interface RunnerNews {
    data class ComesBack(val text: String) : RunnerNews

    data class Reached(val text: String) : RunnerNews

    data object SkippedBroken : RunnerNews

    data object NotSkipped : RunnerNews

    data object NotSaved : RunnerNews
}

/** Where to go when a session is over. */
internal sealed interface RunnerExit {
    data class Summary(val graded: Int) : RunnerExit

    /** Nothing was graded: there is nothing to sum up. */
    data object Leave : RunnerExit

    /** The answers are safe on the phone, but the server could not be asked. */
    data object Offline : RunnerExit
}

/** "4 days" gives "Back in 4 days"; "< 10 min" gives "Back in under 10 min". */
internal fun comesBack(label: String): String = "Back in ${label.replace("< ", "under ")}"
