package tech.playchess.replaychess.feature.auth.signin

import android.util.Log
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import com.clerk.api.Clerk
import com.clerk.api.auth.types.MfaType
import com.clerk.api.auth.types.VerificationType
import com.clerk.api.network.model.error.ClerkErrorResponse
import com.clerk.api.network.model.factor.Factor
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.session.GetTokenOptions
import com.clerk.api.session.Session
import com.clerk.api.session.SessionVerification
import com.clerk.api.session.sendEmailCode
import com.clerk.api.session.sendMfaPhoneCode
import com.clerk.api.session.sendPhoneCode
import com.clerk.api.session.startVerification
import com.clerk.api.session.verifyWithBackupCode
import com.clerk.api.session.verifyWithEmailCode
import com.clerk.api.session.verifyWithMfaPhoneCode
import com.clerk.api.session.verifyWithPassword
import com.clerk.api.session.verifyWithPhoneCode
import com.clerk.api.session.verifyWithTOTP
import com.clerk.api.signin.SignIn
import com.clerk.api.signin.resetPassword
import com.clerk.api.signin.sendMfaEmailCode
import com.clerk.api.signin.sendResetPasswordEmailCode
import com.clerk.api.signin.verifyCode
import com.clerk.api.signin.verifyMfaCode
import com.clerk.api.signup.SignUp
import com.clerk.api.signup.sendCode
import com.clerk.api.signup.verifyCode
import com.clerk.api.sso.OAuthProvider
import com.clerk.api.sso.OAuthResult
import com.clerk.api.sso.SSOCancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import tech.playchess.replaychess.core.data.auth.AuthProvider
import java.io.IOException
import javax.inject.Inject
import kotlin.math.ceil

/** The sign-in screens' way to Clerk (docs/native/analysis/02 §2.6, §3). */
internal class ClerkAuthGateway @Inject constructor(private val auth: AuthProvider) : AuthGateway {
    private var attempt: SignIn? = null
    private var newAccount: SignUp? = null
    private var verification: Session? = null

    override suspend fun companies(): List<SignInCompany> {
        withTimeoutOrNull(START_TIMEOUT_MILLIS) { Clerk.isInitialized.first { it } }
        val offered = Clerk.socialProviders.values.filter { it.enabled && it.authenticatable && !it.notSelectable }.map { it.strategy }
        return SignInCompany.entries.filter { it.provider.strategy in offered }
    }

    // Sign in

    override suspend fun signIn(email: String, password: String): AuthStep {
        val result = Clerk.auth.signInWithPassword {
            identifier = email
            this.password = password
        }
        return if (result.isSignedInAlready()) AuthStep.Done else step(result.get(), email)
    }

    private suspend fun step(signIn: SignIn, email: String): AuthStep {
        attempt = signIn
        return when (signIn.status) {
            SignIn.Status.COMPLETE -> AuthStep.Done
            SignIn.Status.NEEDS_CLIENT_TRUST, SignIn.Status.NEEDS_SECOND_FACTOR -> {
                attempt = signIn.sendMfaEmailCode().get()
                AuthStep.DeviceCode(signIn.identifier ?: email)
            }
            else -> {
                Log.w(TAG, "Sign-in stopped at ${signIn.statusRawValue}")
                throw AuthException(AuthFailure.Other)
            }
        }
    }

    override suspend fun sendDeviceCode() {
        attempt = current(attempt).sendMfaEmailCode().get()
    }

    override suspend fun confirmDevice(code: String) {
        val result = current(attempt).verifyMfaCode(code, MfaType.EMAIL_CODE).get()
        attempt = result
        if (result.status != SignIn.Status.COMPLETE) throw AuthException(AuthFailure.WrongCode)
    }

    // Sign up

    override suspend fun signUp(email: String, password: String): AuthStep {
        val signUp = Clerk.auth.signUp {
            this.email = email
            this.password = password
            unsafeMetadata = METADATA
        }.get()
        newAccount = signUp
        if (signUp.status == SignUp.Status.COMPLETE) return AuthStep.Done
        newAccount = signUp.sendCode { this.email = email }.get()
        return AuthStep.VerifyEmail(email)
    }

    override suspend fun changeSignUp(email: String) {
        // Clerk's SDK writes another address into the sign-up before it sends the code.
        newAccount = current(newAccount).sendCode { this.email = email }.get()
    }

    override suspend fun sendSignUpCode() {
        val signUp = current(newAccount)
        newAccount = signUp.sendCode { email = signUp.emailAddress }.get()
    }

    override suspend fun confirmSignUp(code: String) {
        val result = current(newAccount).verifyCode(code, VerificationType.EMAIL).get()
        newAccount = result
        if (result.status != SignUp.Status.COMPLETE) throw AuthException(AuthFailure.Other)
    }

    // Google and Apple

    override suspend fun signIn(company: SignInCompany): AuthStep {
        val result = when (company) {
            SignInCompany.Google -> google()
            SignInCompany.Apple -> Clerk.auth.signInWithOAuth(company.provider, unsafeMetadata = METADATA)
        }
        if (result.isSignedInAlready()) return AuthStep.Done
        return when (val outcome = result.get().outcome) {
            is OAuthResult.Outcome.SignIn -> step(outcome.signIn, outcome.signIn.identifier.orEmpty())
            is OAuthResult.Outcome.SignUp -> {
                newAccount = outcome.signUp
                if (outcome.signUp.status != SignUp.Status.COMPLETE) {
                    Log.w(TAG, "Sign-up with ${company.title} lacks ${outcome.signUp.missingFields}")
                    throw AuthException(AuthFailure.Other)
                }
                AuthStep.Done
            }
            OAuthResult.Outcome.Empty -> throw AuthException(AuthFailure.Other)
        }
    }

    /** The phone's own sheet where Clerk knows our Google client; the browser when the phone has no account or no Google Play. */
    private suspend fun google(): ClerkResult<OAuthResult, ClerkErrorResponse> {
        if (Clerk.isGoogleOneTapEnabled) {
            val result = Clerk.auth.signInWithGoogleOneTap(unsafeMetadata = METADATA)
            val reason = (result as? ClerkResult.Failure)?.throwable
            if (reason !is GetCredentialException || reason is GetCredentialCancellationException) return result
        }
        return Clerk.auth.signInWithOAuth(OAuthProvider.GOOGLE, unsafeMetadata = METADATA)
    }

    // A new password

    override suspend fun startReset(email: String) {
        val signIn = Clerk.auth.signIn { this.email = email }.get()
        attempt = signIn
        if (signIn.supportedFirstFactors?.none { it.strategy == "reset_password_email_code" } == true) throw AuthException(AuthFailure.NoPassword)
        attempt = signIn.sendResetPasswordEmailCode().get()
    }

    override suspend fun finishReset(code: String, password: String) {
        // The new session waits until the person has read that the password is changed.
        auth.holdNewSession(true)
        try {
            var signIn = current(attempt)
            // The code counts once: after a refused password only the password is sent again.
            if (signIn.status != SignIn.Status.NEEDS_NEW_PASSWORD) signIn = signIn.verifyCode(code).get()
            attempt = signIn
            if (signIn.status != SignIn.Status.NEEDS_NEW_PASSWORD) throw AuthException(AuthFailure.WrongCode)
            signIn = signIn.resetPassword(password, signOutOfOtherSessions = true).get()
            attempt = signIn
            if (signIn.status != SignIn.Status.COMPLETE) throw AuthException(AuthFailure.Other)
        } catch (failure: Exception) {
            auth.holdNewSession(false)
            throw failure
        }
    }

    override fun enter() = auth.holdNewSession(false)

    /** Clerk keeps the attempt with the phone, not with the app's memory. */
    override suspend fun resume(code: AuthCode): Boolean {
        withTimeoutOrNull(START_TIMEOUT_MILLIS) { Clerk.isInitialized.first { it } } ?: return false
        if (code == AuthCode.NewAccount) {
            newAccount = Clerk.auth.currentSignUp?.takeIf { it.status == SignUp.Status.MISSING_REQUIREMENTS }
            return newAccount != null
        }
        val open = if (code == AuthCode.NewPhone) {
            setOf(SignIn.Status.NEEDS_CLIENT_TRUST, SignIn.Status.NEEDS_SECOND_FACTOR)
        } else {
            setOf(SignIn.Status.NEEDS_FIRST_FACTOR, SignIn.Status.NEEDS_NEW_PASSWORD)
        }
        attempt = Clerk.auth.currentSignIn?.takeIf { it.status in open }
        return attempt != null
    }

    // Step-up

    override suspend fun startStepUp(): List<StepUpMethod> {
        val session = Clerk.session ?: throw AuthException(AuthFailure.Other)
        verification = session
        return methods(session.startVerification(SessionVerification.Level.SECOND_FACTOR).get())
    }

    override suspend fun sendStepUpCode(method: StepUpMethod) {
        val session = current(verification)
        when (method) {
            is StepUpMethod.EmailCode -> session.sendEmailCode(method.id).get()
            is StepUpMethod.PhoneCode -> (if (method.isSecond) session.sendMfaPhoneCode(method.id) else session.sendPhoneCode(method.id)).get()
            StepUpMethod.Password, StepUpMethod.Authenticator, StepUpMethod.BackupCode -> Unit
        }
    }

    override suspend fun confirmStepUp(method: StepUpMethod, answer: String): List<StepUpMethod> {
        val session = current(verification)
        val result = when (method) {
            is StepUpMethod.EmailCode -> session.verifyWithEmailCode(answer)
            is StepUpMethod.PhoneCode -> if (method.isSecond) session.verifyWithMfaPhoneCode(answer) else session.verifyWithPhoneCode(answer)
            StepUpMethod.Password -> session.verifyWithPassword(answer)
            StepUpMethod.Authenticator -> session.verifyWithTOTP(answer)
            StepUpMethod.BackupCode -> session.verifyWithBackupCode(answer)
        }.get()
        if (result.status != SessionVerification.Status.COMPLETE) return methods(result).ifEmpty { throw AuthException(AuthFailure.Other) }
        // The server reads the confirmation from the token.
        Clerk.auth.getToken(GetTokenOptions(skipCache = true)).get()
        return emptyList()
    }

    /** Email first, then phone, then the password (`web/components/auth/step-up-flow.ts`). */
    private fun methods(verification: SessionVerification): List<StepUpMethod> {
        val isSecond = verification.status == SessionVerification.Status.NEEDS_SECOND_FACTOR
        val factors = if (isSecond) verification.supportedSecondFactors else verification.supportedFirstFactors
        return factors.orEmpty().filter { it.strategy in ORDER }.sortedBy { ORDER.indexOf(it.strategy) }.mapNotNull { it.method(isSecond) }
    }

    private fun Factor.method(isSecond: Boolean): StepUpMethod? = when (strategy) {
        "email_code" -> emailAddressId?.let { StepUpMethod.EmailCode(it, safeIdentifier ?: "your email") }
        "phone_code" -> phoneNumberId?.let { StepUpMethod.PhoneCode(it, safeIdentifier ?: "your phone", isSecond) }
        "password" -> StepUpMethod.Password
        "totp" -> StepUpMethod.Authenticator
        "backup_code" -> StepUpMethod.BackupCode
        else -> null
    }

    // Helpers

    /** What the person wanted anyway; the app's `AuthProvider` tells everybody. */
    private fun ClerkResult<*, ClerkErrorResponse>.isSignedInAlready(): Boolean =
        this is ClerkResult.Failure && error?.errors?.firstOrNull()?.code in setOf("session_exists", "identifier_already_signed_in")

    private fun <T> current(value: T?): T = value ?: throw AuthException(AuthFailure.Other)

    private fun <T : Any> ClerkResult<T, ClerkErrorResponse>.get(): T = when (this) {
        is ClerkResult.Success -> value
        is ClerkResult.Failure -> {
            val failure = reason()
            if (failure == AuthFailure.Other) Log.w(TAG, "Clerk refused: ${error?.errors?.firstOrNull()?.code ?: throwable?.javaClass?.simpleName}")
            throw AuthException(failure, throwable)
        }
    }

    private fun ClerkResult.Failure<ClerkErrorResponse>.reason(): AuthFailure {
        val first = error?.errors?.firstOrNull()
        val meta = first?.meta
        return when {
            first != null -> AuthFailure.of(
                first.code,
                field = meta.text("param_name") ?: meta.text("paramName"),
                wait = (meta.number("lockout_expires_in_seconds") ?: meta.number("lockoutExpiresInSeconds"))?.let { ceil(it).toInt() },
                text = first.longMessage ?: first.message,
            )
            throwable is SSOCancellationException || throwable is GetCredentialCancellationException -> AuthFailure.Cancelled
            throwable is IOException -> AuthFailure.Unreachable
            code == HTTP_TOO_MANY -> AuthFailure.of("too_many_requests")
            else -> AuthFailure.Other
        }
    }

    private fun JsonObject?.text(name: String) = (this?.get(name) as? JsonPrimitive)?.contentOrNull

    private fun JsonObject?.number(name: String) = (this?.get(name) as? JsonPrimitive)?.doubleOrNull

    private val SignInCompany.provider: OAuthProvider
        get() = when (this) {
            SignInCompany.Google -> OAuthProvider.GOOGLE
            SignInCompany.Apple -> OAuthProvider.APPLE
        }

    private companion object {
        const val TAG = "SignIn"
        const val START_TIMEOUT_MILLIS = 10_000L
        const val HTTP_TOO_MANY = 429
        val ORDER = listOf("email_code", "totp", "phone_code", "password", "backup_code")

        /** The server's list of sources has no name for the apps yet, and it drops a name that it does not know (`02` §3.3). */
        val METADATA: Map<String, Any> = mapOf("signupSource" to "other", "v" to 1)
    }
}
