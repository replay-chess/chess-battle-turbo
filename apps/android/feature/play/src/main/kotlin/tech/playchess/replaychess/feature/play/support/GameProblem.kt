package tech.playchess.replaychess.feature.play.support

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.feature.play.hub.HubCopy

/** The limit of a day, not the one of a minute: tomorrow it works again. */
internal val ApiError.isDailyLimit: Boolean
    get() = status == 429 && (detail("window") == "day" || reason == "challenge_daily_limit")

/** Why a game was not made from a position or an invitation, and what the screen says about it. */
internal sealed interface GameProblem {
    data class Text(val text: String) : GameProblem

    /** [gameRef] has to end first. */
    data class LiveGame(val gameRef: String) : GameProblem

    /** Too many: until then, on the server's clock. */
    data class Wait(val until: Long) : GameProblem

    companion object {
        const val DEFAULT_WAIT_SECONDS = 30

        /** [what]: "Couldn’t create the game." */
        fun of(error: ApiError, now: Long, what: String): GameProblem {
            val gameRef = error.detail("gameRef")
            return when {
                error.reason == "already_in_game" && gameRef != null -> LiveGame(gameRef)
                error.isDailyLimit -> Text(HubCopy.DAILY_CAP)
                error.code == ApiErrorCode.RATE_LIMITED -> Wait(now + (error.retryAfterSeconds ?: DEFAULT_WAIT_SECONDS) * 1_000L)
                error.isConnectionProblem -> Text("$what Check your connection and try again.")
                else -> Text("$what Try again.")
            }
        }
    }
}

/** Who looks at something that only members can use. */
internal sealed interface Viewer {
    data object Guest : Viewer

    data class Paywall(val reason: PaywallReason) : Viewer

    data object Member : Viewer
}
