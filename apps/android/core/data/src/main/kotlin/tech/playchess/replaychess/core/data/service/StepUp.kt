package tech.playchess.replaychess.core.data.service

import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.staticCompositionLocalOf
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException

/**
 * Asks the person to prove that it is them, right before something that cannot be taken back (`02` section 2.6). The sign-in
 * feature shows the sheet "Confirm It’s You" over whatever is on the screen. Any view model or screen can ask:
 *
 * ```
 * stepUp.confirmed("delete your account") { api.send(AccountApi.delete(…)) }
 * ```
 */
interface StepUp {
    /** [purpose] completes the sentence "To …, confirm it’s you." */
    suspend fun confirm(purpose: String): StepUpAnswer
}

enum class StepUpAnswer {
    /** Proven, and the next request carries a new token. */
    Confirmed,

    /** The person closed the sheet. */
    Cancelled,

    /** This account has nothing to confirm with here. */
    Unavailable,
}

/** The person closed the sheet: nothing was done. [message] is for the screen. */
class StepUpCancelled : Exception("You didn’t confirm it’s you, so nothing changed.") {
    override val message: String get() = super.message.orEmpty()
}

/**
 * Runs [work]. When the server wants a fresh confirmation first (403 `reverification_required`), asks for it and runs [work]
 * once more. Throws [StepUpCancelled] when the sheet was closed, else what [work] throws.
 */
suspend fun <T> StepUp.confirmed(purpose: String, work: suspend () -> T): T = try {
    work()
} catch (e: ApiException) {
    if (e.error.code != ApiErrorCode.REVERIFICATION_REQUIRED) throw e
    when (confirm(purpose)) {
        StepUpAnswer.Confirmed -> work()
        StepUpAnswer.Cancelled -> throw StepUpCancelled()
        StepUpAnswer.Unavailable -> throw e
    }
}

/** Nobody can be asked: previews and tests. */
object NoStepUp : StepUp {
    override suspend fun confirm(purpose: String): StepUpAnswer = StepUpAnswer.Unavailable
}

/** For screens. A view model asks Hilt for [StepUp]. */
val LocalStepUp: ProvidableCompositionLocal<StepUp> = staticCompositionLocalOf { NoStepUp }
