package tech.playchess.replaychess.feature.auth.signin

import android.os.SystemClock
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import javax.inject.Inject

internal sealed interface AuthPage {
    /** The first screen of somebody who is signed out. */
    data object Welcome : AuthPage

    data object SignIn : AuthPage

    data object SignUp : AuthPage

    /** The code that proves the address of a new account. */
    data class VerifyEmail(val sentTo: String) : AuthPage

    /** The code that proves a new phone. */
    data class DeviceCode(val sentTo: String) : AuthPage

    data object ResetEmail : AuthPage

    data class ResetPassword(val sentTo: String) : AuthPage

    data object ResetDone : AuthPage
}

internal enum class AuthField { Email, Password, Code }

internal sealed interface AuthWork {
    data object Form : AuthWork

    data object Resend : AuthWork

    data class With(val company: SignInCompany) : AuthWork
}

/**
 * An error below a [field], or above the form when that is null. It is gone as soon as the field says something else than
 * [about]. [help]: the page that helps.
 */
internal data class AuthProblem(val message: String, val field: AuthField? = null, val about: String = "", val help: AuthHelp? = null)

internal enum class AuthHelp(val label: String, val page: AuthPage) {
    ResetPassword("Reset Password", AuthPage.ResetEmail),
    CreateAccount("Create an Account", AuthPage.SignUp),
    SignInInstead("Sign In Instead", AuthPage.SignIn),
}

internal data class AuthFlowState(
    val page: AuthPage,
    val work: AuthWork? = null,
    val problem: AuthProblem? = null,
    /** Null until the service has answered. */
    val companies: List<SignInCompany>? = null,
    /** Signed in: the app is about to leave. */
    val isDone: Boolean = false,
    val secondsLocked: Int = 0,
    val secondsToNextCode: Int = 0,
) {
    val isBusy get() = work != null || isDone
    val isLocked get() = secondsLocked > 0
}

/**
 * Everything from "Create Account" to a session (AU1 to AU5): one model for all pages, so that a typed address is not lost on
 * the way from one to the other.
 */
@HiltViewModel
internal class AuthFlowViewModel @Inject constructor(
    private val gateway: AuthGateway,
    private val saved: SavedStateHandle,
) : ViewModel() {
    val email = TextFieldState(saved[KEY_EMAIL] ?: "")
    val password = TextFieldState()
    val code = TextFieldState()

    private val mutable = MutableStateFlow(AuthFlowState(AuthPage.SignIn))
    val state: StateFlow<AuthFlowState> = mutable.asStateFlow()

    /** Counts on while the phone sleeps, and nobody can set it. */
    internal var clock: () -> Long = SystemClock::elapsedRealtime

    /** The page that X leads to; null closes the screen. */
    private var home: AuthPage? = null
    private var isOpen = false
    private var lockedUntil = 0L
    private var nextCodeAt = 0L
    private var countdown: Job? = null
    private var running: Job? = null

    /** The sign-up that waits for its code: another address changes it, a new password starts a new one. */
    private var waitingSignUp: Pair<String, String>? = null

    /** [home]: [AuthPage.Welcome] where the flow is the first screen of the app. */
    fun open(page: AuthPage, home: AuthPage?) {
        if (isOpen) return
        isOpen = true
        this.home = home
        val waiting = codePage()
        mutable.update { it.copy(page = waiting ?: page) }
        if (waiting != null) resume(waiting)
        viewModelScope.launch {
            val companies = gateway.companies()
            mutable.update { it.copy(companies = companies) }
        }
    }

    // The code pages stay when the system stops the app: people leave it to read their email.

    private fun remember(page: AuthPage) {
        val (code, sentTo) = when (page) {
            is AuthPage.VerifyEmail -> AuthCode.NewAccount to page.sentTo
            is AuthPage.DeviceCode -> AuthCode.NewPhone to page.sentTo
            is AuthPage.ResetPassword -> AuthCode.NewPassword to page.sentTo
            else -> null to null
        }
        saved[KEY_CODE] = code?.name
        saved[KEY_SENT_TO] = sentTo
    }

    private fun codePage(): AuthPage? {
        val sentTo = saved.get<String>(KEY_SENT_TO) ?: return null
        return when (saved.get<String>(KEY_CODE)) {
            AuthCode.NewAccount.name -> AuthPage.VerifyEmail(sentTo)
            AuthCode.NewPhone.name -> AuthPage.DeviceCode(sentTo)
            AuthCode.NewPassword.name -> AuthPage.ResetPassword(sentTo)
            else -> null
        }
    }

    private fun resume(page: AuthPage) = attempt(AuthWork.Form) {
        if (gateway.resume(AuthCode.valueOf(saved.get<String>(KEY_CODE).orEmpty()))) return@attempt
        // It was too long ago: the form before it, with the address in it.
        turnTo(pageBelow(page) ?: AuthPage.SignIn)
    }

    // Moves

    fun show(next: AuthPage) {
        val now = mutable.value
        if (next == now.page || now.isBusy) return
        code.clearText()
        if (next != AuthPage.SignUp && next != AuthPage.SignIn) password.clearText()
        remember(next)
        mutable.update { it.copy(page = next, problem = null) }
    }

    /** Whoever leaves a page does not wait for its answer. */
    private fun stop() {
        running?.cancel()
        mutable.update { it.copy(work = null) }
    }

    /** X. False: there is nowhere to go inside the flow, so the screen closes. */
    fun close(): Boolean {
        val page = mutable.value.page
        if (page == AuthPage.ResetDone) {
            finish()
            return true
        }
        val home = home ?: return false
        stop()
        show(home)
        return true
    }

    /** Where the system's Back leads inside the flow. Null: out of it. */
    fun pageBelow(page: AuthPage): AuthPage? = when (page) {
        AuthPage.Welcome -> null
        AuthPage.SignIn, AuthPage.SignUp -> home
        is AuthPage.VerifyEmail -> AuthPage.SignUp
        is AuthPage.DeviceCode, AuthPage.ResetEmail -> AuthPage.SignIn
        is AuthPage.ResetPassword -> AuthPage.ResetEmail
        AuthPage.ResetDone -> AuthPage.ResetDone
    }

    fun back() {
        val below = pageBelow(mutable.value.page) ?: return
        stop()
        if (below == AuthPage.ResetDone) finish() else show(below)
    }

    /** Back to the form with the address in it. */
    fun changeEmail() = back()

    private fun finish() {
        mutable.update { it.copy(isDone = true) }
        gateway.enter()
    }

    /** The screen went away while it still had something to say. */
    override fun onCleared() {
        if (mutable.value.page == AuthPage.ResetDone) gateway.enter()
    }

    // The forms

    /** The main button of the page and the action key of the keyboard. [code]: the sixth digit, which the field does not hold yet. */
    fun submit(code: String = this.code.text.toString()) {
        val now = mutable.value
        if (now.isBusy || now.isLocked) return
        mutable.update { it.copy(problem = null) }
        val typed = email.text.toString()
        if (typed != typed.trim()) email.setTextAndPlaceCursorAtEnd(typed.trim())
        val address = typed.trim()
        saved[KEY_EMAIL] = address
        val secret = password.text.toString()
        when (now.page) {
            AuthPage.Welcome -> Unit
            AuthPage.SignIn -> if (hasEmail(address) && hasPassword(secret, "Enter your password.")) {
                attempt(AuthWork.Form) { take(gateway.signIn(address, secret)) }
            }
            AuthPage.SignUp -> if (hasEmail(address) && hasPassword(secret, "Choose a password.")) signUp(address, secret)
            is AuthPage.VerifyEmail -> if (hasCode(code)) confirm { gateway.confirmSignUp(code) }
            is AuthPage.DeviceCode -> if (hasCode(code)) confirm { gateway.confirmDevice(code) }
            AuthPage.ResetEmail -> if (hasEmail(address)) {
                attempt(AuthWork.Form) {
                    gateway.startReset(address)
                    password.clearText()
                    turnTo(AuthPage.ResetPassword(address))
                    codeWasSent()
                }
            }
            is AuthPage.ResetPassword -> if (hasCode(code) && hasPassword(secret, "Choose a password.")) {
                attempt(AuthWork.Form) {
                    gateway.finishReset(code, secret)
                    password.clearText()
                    turnTo(AuthPage.ResetDone)
                }
            }
            AuthPage.ResetDone -> finish()
        }
    }

    private fun signUp(address: String, secret: String) = attempt(AuthWork.Form) {
        val waiting = waitingSignUp
        if (waiting != null && waiting.second == secret) {
            if (waiting.first == address) gateway.sendSignUpCode() else gateway.changeSignUp(address)
            take(AuthStep.VerifyEmail(address))
        } else {
            take(gateway.signUp(address, secret))
        }
        waitingSignUp = address to secret
    }

    fun signIn(company: SignInCompany) {
        if (mutable.value.isBusy) return
        mutable.update { it.copy(problem = null) }
        attempt(AuthWork.With(company)) { take(gateway.signIn(company)) }
    }

    private fun confirm(check: suspend () -> Unit) = attempt(AuthWork.Form) {
        check()
        mutable.update { it.copy(isDone = true) }
    }

    fun resend() {
        val now = mutable.value
        if (now.isBusy || now.secondsToNextCode > 0) return
        mutable.update { it.copy(problem = null) }
        attempt(AuthWork.Resend) {
            when (val page = now.page) {
                is AuthPage.VerifyEmail -> gateway.sendSignUpCode()
                is AuthPage.DeviceCode -> gateway.sendDeviceCode()
                is AuthPage.ResetPassword -> gateway.startReset(page.sentTo)
                else -> return@attempt
            }
            code.clearText()
            codeWasSent()
        }
    }

    // Answers

    private fun take(step: AuthStep) {
        when (step) {
            AuthStep.Done -> mutable.update { it.copy(isDone = true) }
            is AuthStep.VerifyEmail -> {
                turnTo(AuthPage.VerifyEmail(step.sentTo))
                codeWasSent()
            }
            is AuthStep.DeviceCode -> {
                turnTo(AuthPage.DeviceCode(step.sentTo))
                codeWasSent()
            }
        }
    }

    private fun turnTo(page: AuthPage) {
        remember(page)
        mutable.update { it.copy(page = page) }
    }

    private fun attempt(kind: AuthWork, work: suspend () -> Unit) {
        mutable.update { it.copy(work = kind) }
        running = viewModelScope.launch {
            try {
                work()
            } catch (error: AuthException) {
                if (isActive) show(error.failure, kind)
            } finally {
                // After [stop] another one can be running.
                if (isActive) mutable.update { it.copy(work = null) }
            }
        }
    }

    private fun show(failure: AuthFailure, after: AuthWork) {
        when (failure) {
            AuthFailure.Cancelled -> if (after is AuthWork.With) refuse(null, "${after.company.title} sign-in was cancelled.")
            is AuthFailure.TooManyAttempts -> {
                lockedUntil = clock() + failure.seconds.coerceAtLeast(1) * SECOND
                count()
            }
            AuthFailure.WrongPassword -> refuse(AuthField.Password, failure.message, AuthHelp.ResetPassword)
            AuthFailure.UnknownEmail -> refuse(AuthField.Email, failure.message, AuthHelp.CreateAccount)
            AuthFailure.EmailTaken -> refuse(AuthField.Email, failure.message, AuthHelp.SignInInstead)
            AuthFailure.NoPassword -> if (mutable.value.page == AuthPage.ResetEmail) {
                refuse(AuthField.Email, "This account signs in with Google or Apple. It has no password to reset.")
            } else {
                refuse(AuthField.Password, failure.message)
            }
            AuthFailure.PasswordMissing, is AuthFailure.WeakPassword -> refuse(AuthField.Password, failure.message)
            AuthFailure.InvalidEmail, AuthFailure.EmailMissing -> refuse(AuthField.Email, failure.message)
            AuthFailure.WrongCode -> refuse(AuthField.Code, failure.message)
            AuthFailure.ExpiredCode, AuthFailure.CodeUsedUp -> {
                refuse(AuthField.Code, failure.message)
                // This one is worthless: a fresh code can be asked for at once.
                nextCodeAt = 0
                count()
            }
            AuthFailure.Unreachable, AuthFailure.Other -> refuse(null, failure.message)
        }
    }

    // Before anything is sent

    private fun hasEmail(address: String): Boolean {
        val parts = address.split('@')
        return when {
            address.isEmpty() -> refuse(AuthField.Email, AuthFailure.EmailMissing.message)
            parts.size != 2 || parts[0].isEmpty() || '.' !in parts[1] || address.any(Char::isWhitespace) ->
                refuse(AuthField.Email, AuthFailure.InvalidEmail.message)
            else -> true
        }
    }

    private fun hasPassword(secret: String, message: String) = secret.isNotEmpty() || refuse(AuthField.Password, message)

    private fun hasCode(code: String) = code.length == CODE_LENGTH ||
        refuse(AuthField.Code, if (code.isEmpty()) "Enter the code from the email." else "The code has 6 digits.")

    private fun refuse(field: AuthField?, message: String, help: AuthHelp? = null): Boolean {
        mutable.update { it.copy(problem = AuthProblem(message, field, textOf(field), help)) }
        return false
    }

    /** What [field] says now: a problem is shown only while this is what it was about. */
    fun textOf(field: AuthField?): String = when (field) {
        AuthField.Email -> email.text.toString()
        AuthField.Password -> password.text.toString()
        AuthField.Code -> code.text.toString()
        null -> ""
    }

    // Time

    private fun codeWasSent() {
        nextCodeAt = clock() + RESEND_WAIT * SECOND
        count()
    }

    private fun count() {
        countdown?.cancel()
        countdown = viewModelScope.launch {
            while (true) {
                val now = clock()
                val locked = left(lockedUntil - now).coerceAtMost(LONGEST_LOCK)
                val code = left(nextCodeAt - now).coerceAtMost(RESEND_WAIT)
                mutable.update { it.copy(secondsLocked = locked, secondsToNextCode = code) }
                if (locked == 0 && code == 0) break
                delay(SECOND)
            }
        }
    }

    private fun left(millis: Long): Int = ((millis.coerceAtLeast(0) + SECOND - 1) / SECOND).toInt()

    internal companion object {
        const val RESEND_WAIT = 60
        const val CODE_LENGTH = 6
        private const val LONGEST_LOCK = 3599
        private const val SECOND = 1_000L
        private const val KEY_EMAIL = "email"
        private const val KEY_CODE = "code"
        private const val KEY_SENT_TO = "sentTo"

        /** "1:05" */
        fun clockText(seconds: Int): String = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
    }
}
