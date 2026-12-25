package tech.playchess.replaychess.feature.settings.account

import androidx.compose.runtime.Immutable
import kotlinx.coroutines.flow.StateFlow
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.core.data.service.StepUpCancelled

/** How a person signs in, and the changes to it. Clerk keeps all of this; the fixtures have a stand-in. */
internal interface AccountSecurity {
    val methods: StateFlow<SignInMethods>

    /** Adds the address and sends it a code. Throws [SecurityProblem], as the others do. */
    suspend fun startEmailChange(email: String)

    suspend fun resendEmailCode()

    suspend fun confirmEmailChange(code: String)

    /** [current] null: there was none yet. */
    suspend fun savePassword(current: String?, new: String)
}

@Immutable
internal data class SignInMethods(
    val email: String? = null,
    val hasPassword: Boolean = false,
    val providers: List<Provider> = emptyList(),
) {
    /** [name]: "Google" or "Apple". */
    data class Provider(val name: String, val email: String)
}

/** What went wrong, without Clerk's own words. */
internal enum class SecurityFailure {
    /** The person has to confirm first that it is really them. */
    NeedsStepUp,
    WrongCode,
    ExpiredCode,
    WrongPassword,
    WeakPassword,
    ShortPassword,
    EmailTaken,
    EmailInvalid,
    TooManyTries,
    Offline,
    Other,
    ;

    companion object {
        /** From Clerk's error code. */
        fun of(code: String?): SecurityFailure = when (code) {
            "session_reverification_required" -> NeedsStepUp
            "form_code_incorrect", "verification_failed", "form_param_max_length_exceeded" -> WrongCode
            "verification_expired" -> ExpiredCode
            "form_password_incorrect" -> WrongPassword
            "form_password_length_too_short" -> ShortPassword
            "form_password_pwned", "form_password_validation_failed", "form_password_not_strong_enough" -> WeakPassword
            "form_identifier_exists", "email_address_exists" -> EmailTaken
            "form_param_format_invalid", "form_param_nil" -> EmailInvalid
            "too_many_requests", "rate_limit_exceeded", "user_locked" -> TooManyTries
            else -> Other
        }
    }
}

internal class SecurityProblem(val failure: SecurityFailure, cause: Throwable? = null) : Exception(failure.name, cause)

/** As `StepUp.confirmed` does for our server: when Clerk wants a fresh confirmation, asks for it and runs [work] once more. */
internal suspend fun <T> StepUp.guarded(purpose: String, work: suspend () -> T): T = try {
    work()
} catch (e: SecurityProblem) {
    if (e.failure != SecurityFailure.NeedsStepUp) throw e
    when (confirm(purpose)) {
        StepUpAnswer.Confirmed -> work()
        StepUpAnswer.Cancelled -> throw StepUpCancelled()
        StepUpAnswer.Unavailable -> throw e
    }
}
