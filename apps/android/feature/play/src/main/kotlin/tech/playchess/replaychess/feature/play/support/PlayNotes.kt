package tech.playchess.replaychess.feature.play.support

import androidx.compose.runtime.Composable
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.feature.play.hub.HubCopy

/** What went wrong with the last tap. */
@Composable
internal fun GameProblemNote(problem: GameProblem?, onOpenGame: (String) -> Unit) {
    when (problem) {
        null -> Unit
        is GameProblem.Text -> RcBanner(problem.text, tone = RcBannerTone.Bad)
        is GameProblem.LiveGame -> RcBanner(
            HubCopy.LIVE_GAME_FIRST,
            tone = RcBannerTone.Bad,
            actionLabel = QueueCopy.RETURN_TO_GAME,
            onAction = { onOpenGame(problem.gameRef) },
        )
        is GameProblem.Wait -> RcBanner(HubCopy.rateLimited(secondsLeft(problem.until)), tone = RcBannerTone.Warn)
    }
}
