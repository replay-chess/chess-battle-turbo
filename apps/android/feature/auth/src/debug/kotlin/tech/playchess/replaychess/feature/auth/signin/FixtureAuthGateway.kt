package tech.playchess.replaychess.feature.auth.signin

import dagger.Binds
import dagger.Lazy
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.fixture.FixtureSignIn
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.feature.auth.AuthDoubles
import tech.playchess.replaychess.feature.auth.onboarding.FixtureLichess
import tech.playchess.replaychess.feature.auth.onboarding.LichessGateway
import javax.inject.Inject

/**
 * The sign-in service of fixture mode and of tests: no network, no account. It takes any address and password, and the code
 * 424242 as Clerk's test addresses do. What stands before the "@" chooses an answer: "nobody", "taken", "locked", "google",
 * "offline"; the password "wrong" is wrong.
 */
internal class FixtureAuthGateway(
    /** How long every answer takes, so that a waiting button can be seen. */
    private val pauseMillis: Long = 400,
    private val onSignedIn: () -> Unit = {},
) : AuthGateway {
    var offered = SignInCompany.entries.toList()
    var stepUpMethods = listOf(StepUpMethod.EmailCode("idn_1", "k•••@example.com"), StepUpMethod.Password)

    /** Whether an attempt from before a restart still waits for its code. */
    var isWaiting = true

    /** What was asked for, in order, for tests. */
    val calls = mutableListOf<String>()

    /** Thrown by the next call, once. */
    var nextFailure: AuthFailure? = null

    private suspend fun answer(call: String, email: String = "") {
        calls += call
        delay(pauseMillis)
        nextFailure?.let {
            nextFailure = null
            throw AuthException(it)
        }
        val failure = when (email.substringBefore('@')) {
            "nobody" -> AuthFailure.UnknownEmail
            "taken" -> AuthFailure.EmailTaken
            "locked" -> AuthFailure.TooManyAttempts(95)
            "google" -> AuthFailure.NoPassword
            "offline" -> AuthFailure.Unreachable
            else -> return
        }
        throw AuthException(failure)
    }

    private fun check(code: String) {
        if (code != CODE) throw AuthException(if (code == EXPIRED) AuthFailure.ExpiredCode else AuthFailure.WrongCode)
    }

    private fun checkNew(password: String) {
        if (password.length < AuthFailure.USUAL_MINIMUM) throw AuthException(AuthFailure.WeakPassword())
    }

    override suspend fun companies() = offered

    override suspend fun signIn(email: String, password: String): AuthStep {
        answer("signIn $email", email)
        if (password == "wrong") throw AuthException(AuthFailure.WrongPassword)
        return AuthStep.DeviceCode(email)
    }

    override suspend fun sendDeviceCode() = answer("sendDeviceCode")

    override suspend fun confirmDevice(code: String) {
        answer("confirmDevice $code")
        check(code)
        onSignedIn()
    }

    override suspend fun signUp(email: String, password: String): AuthStep {
        answer("signUp $email", email)
        checkNew(password)
        return AuthStep.VerifyEmail(email)
    }

    override suspend fun changeSignUp(email: String) = answer("changeSignUp $email", email)

    override suspend fun sendSignUpCode() = answer("sendSignUpCode")

    override suspend fun confirmSignUp(code: String) {
        answer("confirmSignUp $code")
        check(code)
        onSignedIn()
    }

    override suspend fun signIn(company: SignInCompany): AuthStep {
        answer("signIn with ${company.title}")
        onSignedIn()
        return AuthStep.Done
    }

    override suspend fun startReset(email: String) = answer("startReset $email", email)

    override suspend fun finishReset(code: String, password: String) {
        answer("finishReset $code")
        check(code)
        checkNew(password)
    }

    override fun enter() {
        calls += "enter"
        onSignedIn()
    }

    override suspend fun resume(code: AuthCode): Boolean {
        answer("resume $code")
        return isWaiting
    }

    override suspend fun startStepUp(): List<StepUpMethod> {
        answer("startStepUp")
        return stepUpMethods
    }

    override suspend fun sendStepUpCode(method: StepUpMethod) = answer("sendStepUpCode")

    override suspend fun confirmStepUp(method: StepUpMethod, answer: String): List<StepUpMethod> {
        answer("confirmStepUp")
        if (method == StepUpMethod.Password) {
            if (answer == "wrong") throw AuthException(AuthFailure.WrongPassword)
        } else {
            check(answer)
        }
        return emptyList()
    }

    companion object {
        const val CODE = "424242"
        const val EXPIRED = "000000"
    }
}

/** While a scenario runs nothing of this module leaves the phone. */
internal class FixtureAuthDoubles @Inject constructor(
    options: LaunchOptions,
    person: Lazy<FixtureSignIn>,
    returns: LichessReturns,
) : AuthDoubles {
    override val auth: AuthGateway? = if (options.fixtures == null) null else FixtureAuthGateway { person.get().signIn() }
    override val lichess: LichessGateway? = if (options.fixtures == null) null else FixtureLichess(returns)
}

@Module
@InstallIn(SingletonComponent::class)
internal interface FixtureAuthModule {
    @Binds fun doubles(doubles: FixtureAuthDoubles): AuthDoubles
}
