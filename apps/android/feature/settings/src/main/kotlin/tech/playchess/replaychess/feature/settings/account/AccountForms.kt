package tech.playchess.replaychess.feature.settings.account

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.model.UsernameAnswer
import tech.playchess.replaychess.core.data.model.UsernameAvailability
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpCancelled
import tech.playchess.replaychess.feature.settings.ui.Words

/** What the page Account can have open above it. */
@Stable
internal sealed interface AccountSheet {
    /** Something is being done that must not be cut off. */
    val isBusy: Boolean

    /** The sheet has gone. */
    fun close() = Unit
}

/** A new address, then the code that was sent to it. */
@Stable
internal class EmailForm(
    private val scope: CoroutineScope,
    private val security: AccountSecurity,
    private val stepUp: StepUp,
    private val now: () -> String?,
    private val onDone: (String) -> Unit,
) : AccountSheet {
    val address = TextFieldState()
    val code = TextFieldState()
    var sentTo by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    override var isBusy by mutableStateOf(false)
        private set
    var resendIn by mutableIntStateOf(0)
        private set
    private var counting: Job? = null

    /** The address that counts today. */
    val current: String? get() = now()

    /** Something else was typed. */
    fun typed() {
        problem = null
    }

    fun send() {
        val email = address.text.trim().toString()
        problem = when {
            !AccountText.looksLikeEmail(email) -> "Enter an email address like name@example.com."
            email.equals(now(), ignoreCase = true) -> "That is already your email."
            else -> return run {
                stepUp.guarded(PURPOSE) { security.startEmailChange(email) }
                sentTo = email
                count()
            }
        }
    }

    fun confirm() {
        val email = sentTo ?: return
        run {
            stepUp.guarded(PURPOSE) { security.confirmEmailChange(code.text.toString()) }
            onDone(email)
        }
    }

    fun resend() {
        if (resendIn > 0) return
        run {
            security.resendEmailCode()
            count()
        }
    }

    override fun close() {
        counting?.cancel()
    }

    private fun count() {
        counting?.cancel()
        resendIn = RESEND_SECONDS
        counting = scope.launch {
            while (resendIn > 0) {
                delay(1_000)
                resendIn--
            }
        }
    }

    private fun run(work: suspend () -> Unit) {
        if (isBusy) return
        isBusy = true
        problem = null
        scope.launch {
            try {
                work()
            } catch (e: SecurityProblem) {
                problem = words(e.failure)
                if (e.failure == SecurityFailure.WrongCode) code.clearText()
            } catch (e: StepUpCancelled) {
                problem = e.message
            } finally {
                isBusy = false
            }
        }
    }

    companion object {
        private const val PURPOSE = "change your email"
        const val RESEND_SECONDS = 45

        fun words(failure: SecurityFailure): String = when (failure) {
            SecurityFailure.EmailTaken -> "That email is already used by another account."
            SecurityFailure.EmailInvalid -> "Enter an email address like name@example.com."
            SecurityFailure.WrongCode, SecurityFailure.ExpiredCode -> "That code didn’t work. Check it or resend."
            SecurityFailure.TooManyTries -> "Too many tries. Wait a minute and try again."
            SecurityFailure.Offline -> "You are offline. Try again when you have a connection."
            else -> "Couldn’t change your email. Try again."
        }
    }
}

/** A new password, and the current one when there is one. */
@Stable
internal class PasswordForm(
    private val scope: CoroutineScope,
    private val security: AccountSecurity,
    private val stepUp: StepUp,
    private val onDone: () -> Unit,
) : AccountSheet {
    enum class Field { Current, New, Form }

    data class Problem(val field: Field, val text: String)

    val hasPassword: Boolean = security.methods.value.hasPassword
    val current = TextFieldState()
    val new = TextFieldState()
    val repeated = TextFieldState()
    var problem by mutableStateOf<Problem?>(null)
        private set
    override var isBusy by mutableStateOf(false)
        private set

    val canSave: Boolean get() = new.text.isNotEmpty() && repeated.text.isNotEmpty() && (!hasPassword || current.text.isNotEmpty())

    fun error(field: Field): String? = problem?.takeIf { it.field == field }?.text

    fun save() {
        if (isBusy || !canSave) return
        problem = check(new.text.toString(), repeated.text.toString())
        if (problem != null) return
        isBusy = true
        scope.launch {
            try {
                stepUp.guarded("change your password") {
                    security.savePassword(if (hasPassword) current.text.toString() else null, new.text.toString())
                }
                onDone()
            } catch (e: SecurityProblem) {
                problem = problem(e.failure)
            } catch (e: StepUpCancelled) {
                problem = Problem(Field.Form, e.message)
            } finally {
                isBusy = false
            }
        }
    }

    override fun close() {
        listOf(current, new, repeated).forEach(TextFieldState::clearText)
    }

    companion object {
        private const val SHORT = "Use at least 8 characters."

        fun check(new: String, repeated: String): Problem? = when {
            new.length < 8 -> Problem(Field.New, SHORT)
            new != repeated -> Problem(Field.New, "The two passwords don’t match.")
            else -> null
        }

        fun problem(failure: SecurityFailure): Problem = when (failure) {
            SecurityFailure.WrongPassword -> Problem(Field.Current, "That isn’t your current password.")
            SecurityFailure.ShortPassword -> Problem(Field.New, SHORT)
            SecurityFailure.WeakPassword ->
                Problem(Field.New, "Choose a stronger password: that one has appeared in a data breach or is too common.")
            SecurityFailure.TooManyTries -> Problem(Field.Form, "Too many tries. Wait a minute and try again.")
            SecurityFailure.Offline -> Problem(Field.Form, "You are offline. Try again when you have a connection.")
            else -> Problem(Field.Form, "Couldn’t save your password. Try again.")
        }
    }
}

/** A new handle with a look whether it is free, while the person types. */
@Stable
internal class UsernameForm(
    private val scope: CoroutineScope,
    private val api: ApiClient,
    private val current: String?,
    private val onDone: (UsernameAnswer) -> Unit,
) : AccountSheet {
    val typed = TextFieldState(current.orEmpty())
    var hint by mutableStateOf<UsernameHint>(UsernameHint.Rule)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    override var isBusy by mutableStateOf(false)
        private set
    private val checking: Job = scope.launch {
        snapshotFlow { UsernameHint.clean(typed.text) }.distinctUntilChanged().collectLatest(::check)
    }

    val name: String get() = UsernameHint.clean(typed.text)
    val isFirst: Boolean get() = current == null

    private suspend fun check(name: String) {
        problem = null
        hint = UsernameHint.local(name, current)
        if (hint != UsernameHint.Checking) return
        delay(PAUSE_MILLIS)
        try {
            hint = UsernameHint.of(api.send(ProfileApi.usernameAvailable(name)).data)
        } catch (e: ApiException) {
            hint = UsernameHint.Rule
            problem = when {
                e.error.code == ApiErrorCode.RATE_LIMITED -> "Too many searches. Wait a minute, then try again."
                e.error.isConnectionProblem -> "You are offline. Try again when you have a connection."
                else -> "Couldn’t check that name. Try again."
            }
        }
    }

    fun use(name: String) = typed.setTextAndPlaceCursorAtEnd(name)

    fun save() {
        if (hint != UsernameHint.Free || isBusy) return
        isBusy = true
        scope.launch {
            try {
                onDone(api.send(ProfileApi.changeUsername(name)).data)
            } catch (e: ApiException) {
                problem = when {
                    e.error.code == ApiErrorCode.CONFLICT -> "Couldn’t update your username. That name was taken a moment ago."
                    e.error.reason == "cooldown" -> UsernameHint.Cooldown(e.error.detail("until")).words
                    e.error.isConnectionProblem -> "You are offline. Try again when you have a connection."
                    else -> "Couldn’t update your username. Try again."
                }
            } finally {
                isBusy = false
            }
        }
    }

    override fun close() = checking.cancel()

    private companion object {
        const val PAUSE_MILLIS = 300L
    }
}

/** What the form says about the name that is typed. */
internal sealed interface UsernameHint {
    data object Rule : UsernameHint
    data object Invalid : UsernameHint
    data object Checking : UsernameHint
    data object Free : UsernameHint
    data object Reserved : UsernameHint
    data object Current : UsernameHint

    /** [other]: a free one that is close. */
    data class Taken(val other: String?) : UsernameHint
    data class Cooldown(val until: String?) : UsernameHint

    val words: String
        get() = when (this) {
            Rule, Invalid -> "3–20 letters, numbers or underscores"
            Checking -> "Checking…"
            Free -> "Available"
            Reserved -> "Reserved"
            Current -> "That is your username now."
            is Taken -> if (other == null) "Taken" else "Taken. Try $other."
            is Cooldown -> "You can change it again on ${Words.day(until)}"
        }

    val isError: Boolean get() = this is Taken || this is Cooldown || this == Invalid || this == Reserved

    companion object {
        /** The server's rule: 3 to 20 letters, numbers or underscores, not an underscore first. */
        private val shape = Regex("[A-Za-z0-9][A-Za-z0-9_]{2,19}")

        fun clean(text: CharSequence): String = text.trim().removePrefix("@").toString()

        /** What is known without the server. [Checking] when it has to be asked. */
        fun local(name: String, current: String?): UsernameHint = when {
            name == current && name.isNotEmpty() -> Current
            name.length < 3 -> Rule
            shape.matches(name) -> Checking
            else -> Invalid
        }

        fun of(answer: UsernameAvailability): UsernameHint = when {
            answer.available -> Free
            answer.reason == "invalid" -> Invalid
            answer.reason == "reserved" -> Reserved
            answer.reason == "cooldown" -> Cooldown(answer.nextChangeAt)
            else -> Taken(answer.suggestion)
        }
    }
}

internal object AccountText {
    const val HOST = "playchess.tech"
    private val email = Regex("""[^\s@]+@[^\s@]+\.[^\s@]{2,}""")

    fun looksLikeEmail(text: String): Boolean = text.length <= 254 && email.matches(text)

    fun password(methods: SignInMethods): String = when {
        methods.hasPassword -> "Signs you in with your email address"
        methods.providers.isNotEmpty() -> "Not set. You sign in with ${methods.providers.first().name}."
        else -> "Not set. You sign in with a code we email you."
    }

    fun username(name: String?): String =
        if (name == null) "Pick a handle for $HOST/@you" else "$HOST/@$name · you can change it once every 30 days"
}
