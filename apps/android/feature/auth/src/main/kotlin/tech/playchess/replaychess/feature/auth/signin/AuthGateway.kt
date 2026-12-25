package tech.playchess.replaychess.feature.auth.signin

/**
 * The sign-in service as the sign-in screens need it: Clerk in the app, a double in fixture mode and in tests. Every call
 * throws [AuthException].
 *
 * One attempt at a time: a code always belongs to the last `signIn`, `signUp` or `startReset`.
 */
internal interface AuthGateway {
    /** The other companies one can sign in with on this instance. The answer is quick once the app has started. */
    suspend fun companies(): List<SignInCompany>

    suspend fun signIn(email: String, password: String): AuthStep

    /** A new phone proves itself with a code (Clerk's "client trust"). */
    suspend fun sendDeviceCode()

    suspend fun confirmDevice(code: String)

    suspend fun signUp(email: String, password: String): AuthStep

    /** The same sign-up under another address; sends the code. */
    suspend fun changeSignUp(email: String)

    suspend fun sendSignUpCode()

    suspend fun confirmSignUp(code: String)

    /** Signs in or up with the phone's own sheet or in the browser. An unknown person becomes a new account. */
    suspend fun signIn(company: SignInCompany): AuthStep

    /** Sends the code for a new password. */
    suspend fun startReset(email: String)

    /** Signs in at the end; the rest of the app hears of it with [enter]. */
    suspend fun finishReset(code: String, password: String)

    /** The person has read "You’re all set." */
    fun enter()

    /** The system stopped the app while somebody read the email. False: nothing waits for this [code] any longer. */
    suspend fun resume(code: AuthCode): Boolean

    /** The ways to prove who one is, best first. Empty: the account has none. */
    suspend fun startStepUp(): List<StepUpMethod>

    suspend fun sendStepUpCode(method: StepUpMethod)

    /** Empty: confirmed, and a new token is there. Otherwise the ways of the second stage. */
    suspend fun confirmStepUp(method: StepUpMethod, answer: String): List<StepUpMethod>
}

/** What a code is for. */
internal enum class AuthCode { NewAccount, NewPhone, NewPassword }

internal enum class SignInCompany(val title: String) { Google("Google"), Apple("Apple") }

internal sealed interface AuthStep {
    /** Signed in. The app leaves the page by itself. */
    data object Done : AuthStep

    /** A code went to this address, to prove a new device. */
    data class DeviceCode(val sentTo: String) : AuthStep

    /** A code went to this address, to prove that it is the person's. */
    data class VerifyEmail(val sentTo: String) : AuthStep
}

internal sealed interface StepUpMethod {
    /** What the list of ways says. */
    val title: String

    /** Something is sent before the person can answer. */
    val sendsCode: Boolean get() = false

    data class EmailCode(val id: String, val address: String) : StepUpMethod {
        override val title get() = "Email a code to $address"
        override val sendsCode get() = true
    }

    data class PhoneCode(val id: String, val number: String, val isSecond: Boolean = false) : StepUpMethod {
        override val title get() = "Text a code to $number"
        override val sendsCode get() = true
    }

    data object Password : StepUpMethod {
        override val title get() = "Use your password"
    }

    data object Authenticator : StepUpMethod {
        override val title get() = "Use your authenticator app"
    }

    data object BackupCode : StepUpMethod {
        override val title get() = "Use a backup code"
    }
}

internal class AuthException(val failure: AuthFailure, cause: Throwable? = null) : Exception(failure.message, cause)

/** Why signing in did not work, in the words of docs/native/analysis/02 §3.7. */
internal sealed class AuthFailure(val message: String) {
    /** The person closed the sheet or the browser. */
    data object Cancelled : AuthFailure("Sign-in was cancelled.")

    data object WrongPassword : AuthFailure("That password isn’t right. Try again or reset it.")

    data object UnknownEmail : AuthFailure("No account uses this email.")

    /** The account has no password: it signs in with Google or Apple. */
    data object NoPassword : AuthFailure("This account uses Google or Apple. Continue with one of them.")

    data object EmailTaken : AuthFailure("An account already uses this email.")

    /** Too short, too common, or known from a leak. [minimum]: the length that this instance wants, when it says so. */
    data class WeakPassword(val minimum: Int? = null) :
        AuthFailure("Use ${minimum ?: USUAL_MINIMUM} or more characters. Common passwords aren’t allowed.")

    data object InvalidEmail : AuthFailure("Enter a valid email address.")

    data object EmailMissing : AuthFailure("Enter your email address.")

    data object PasswordMissing : AuthFailure("Enter your password.")

    data object WrongCode : AuthFailure("That code doesn’t match. Check the latest email and try again.")

    data object ExpiredCode : AuthFailure("This code has expired. Send a new one below.")

    /** Too many wrong codes: only a new one helps. */
    data object CodeUsedUp : AuthFailure("Too many attempts. Send a new code and try again.")

    data class TooManyAttempts(val seconds: Int) : AuthFailure("Too many attempts. Wait a moment and try again.")

    data object Unreachable : AuthFailure("Couldn’t reach the sign-in service. Check your connection and try again.")

    data object Other : AuthFailure("Something went wrong. Try again.")

    companion object {
        const val USUAL_MINIMUM = 8

        /** Clerk names no time with a plain 429. */
        private const val USUAL_WAIT = 30

        /** [field]: the input the error is about, in Clerk's words. [wait]: seconds until the next try counts. */
        fun of(code: String?, field: String? = null, wait: Int? = null, text: String? = null): AuthFailure = when (code) {
            "user_locked", "too_many_requests", "rate_limit_exceeded" -> TooManyAttempts(wait ?: USUAL_WAIT)
            "form_password_incorrect" -> WrongPassword
            "form_identifier_not_found", "invitation_account_not_exists" -> UnknownEmail
            "strategy_for_user_invalid", "form_password_not_set" -> NoPassword
            "form_identifier_exists" -> EmailTaken
            // "Passwords must be 15 characters or more."
            "form_password_length_too_short" -> WeakPassword(text?.let { NUMBER.find(it) }?.value?.toIntOrNull())
            "form_password_pwned", "form_password_validation_failed", "form_password_size_in_bytes_exceeded",
            "form_password_not_strong_enough", "form_password_length_too_long",
            -> WeakPassword()
            "form_param_nil", "form_param_missing" -> if (field == "password") PasswordMissing else EmailMissing
            "form_param_format_invalid", "form_email_address_blocked", "form_param_value_invalid" -> when (field) {
                "code" -> WrongCode
                "password" -> WeakPassword()
                else -> InvalidEmail
            }
            "form_code_incorrect" -> WrongCode
            "verification_expired" -> ExpiredCode
            "verification_failed" -> CodeUsedUp
            "network_error", "request_timeout" -> Unreachable
            else -> Other
        }

        private val NUMBER = Regex("\\d+")
    }
}
