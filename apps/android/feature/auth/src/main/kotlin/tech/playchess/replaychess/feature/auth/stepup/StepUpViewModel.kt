package tech.playchess.replaychess.feature.auth.stepup

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.feature.auth.signin.AuthException
import tech.playchess.replaychess.feature.auth.signin.AuthFailure
import tech.playchess.replaychess.feature.auth.signin.AuthGateway
import tech.playchess.replaychess.feature.auth.signin.StepUpMethod

internal sealed interface StepUpPage {
    data object Loading : StepUpPage

    /** The ways did not arrive. */
    data class Failed(val message: String) : StepUpPage

    data class Asking(val method: StepUpMethod) : StepUpPage

    /** There is more than one way, and the person wants another one. */
    data object Choosing : StepUpPage

    data object Unavailable : StepUpPage

    data object Confirmed : StepUpPage
}

internal data class StepUpState(
    val purpose: String,
    val page: StepUpPage = StepUpPage.Loading,
    val methods: List<StepUpMethod> = emptyList(),
    val isBusy: Boolean = false,
    val isSending: Boolean = false,
    /** "We sent a new code." */
    val note: String? = null,
    val problem: String? = null,
    /** The answer that [problem] is about: another one makes it old. */
    val about: String = "",
) {
    val lead: String
        get() {
            val how = when (val method = (page as? StepUpPage.Asking)?.method) {
                is StepUpMethod.EmailCode -> "We sent a 6-digit code to ${method.address}."
                is StepUpMethod.PhoneCode -> "We sent a 6-digit code to ${method.number}."
                StepUpMethod.Authenticator -> "Enter the code from your authenticator app."
                StepUpMethod.BackupCode -> "Enter one of your backup codes."
                StepUpMethod.Password, null -> null
            }
            return listOfNotNull("To $purpose, confirm it’s you.", how).joinToString(" ")
        }
}

/** One run of "Confirm It’s You" (docs/native/analysis/02, section 2.6). */
@HiltViewModel(assistedFactory = StepUpViewModel.Factory::class)
internal class StepUpViewModel @AssistedInject constructor(@Assisted purpose: String, private val gateway: AuthGateway) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(purpose: String): StepUpViewModel
    }

    val answer = TextFieldState()
    private val mutable = MutableStateFlow(StepUpState(purpose))
    val state: StateFlow<StepUpState> = mutable.asStateFlow()

    init {
        start()
    }

    fun start() {
        mutable.update { StepUpState(it.purpose) }
        viewModelScope.launch {
            try {
                offer(gateway.startStepUp())
            } catch (e: AuthException) {
                mutable.update { it.copy(page = StepUpPage.Failed(words(e.failure))) }
            }
        }
    }

    private suspend fun offer(methods: List<StepUpMethod>) {
        val first = methods.firstOrNull()
        answer.clearText()
        mutable.update {
            it.copy(methods = methods, page = first?.let(StepUpPage::Asking) ?: StepUpPage.Unavailable, note = null, problem = null)
        }
        if (first != null) send(first)
    }

    fun choose(method: StepUpMethod) {
        answer.clearText()
        mutable.update { it.copy(page = StepUpPage.Asking(method), note = null, problem = null) }
        viewModelScope.launch { send(method) }
    }

    fun showChoices() = mutable.update { if (it.methods.size > 1 && !it.isBusy) it.copy(page = StepUpPage.Choosing) else it }

    fun sendAgain() {
        val method = (mutable.value.page as? StepUpPage.Asking)?.method ?: return
        if (mutable.value.isSending) return
        answer.clearText()
        mutable.update { it.copy(note = null, problem = null) }
        viewModelScope.launch { if (send(method)) mutable.update { it.copy(note = "We sent a new code.") } }
    }

    /** False: it was not sent. */
    private suspend fun send(method: StepUpMethod): Boolean {
        if (!method.sendsCode) return false
        mutable.update { it.copy(isSending = true) }
        try {
            gateway.sendStepUpCode(method)
        } catch (e: AuthException) {
            refuse(e.failure)
            return false
        } finally {
            mutable.update { it.copy(isSending = false) }
        }
        return true
    }

    /** [answer]: the last digit, which the field does not hold yet. */
    fun confirm(answer: String = this.answer.text.toString()) {
        val now = mutable.value
        val method = (now.page as? StepUpPage.Asking)?.method ?: return
        if (now.isBusy || answer.isBlank()) return
        mutable.update { it.copy(isBusy = true, problem = null, note = null) }
        viewModelScope.launch {
            try {
                val second = gateway.confirmStepUp(method, answer.trim())
                mutable.update { it.copy(isBusy = false) }
                if (second.isNotEmpty()) return@launch offer(second)
                this@StepUpViewModel.answer.clearText()
                mutable.update { it.copy(page = StepUpPage.Confirmed) }
            } catch (e: AuthException) {
                refuse(e.failure)
            } finally {
                mutable.update { it.copy(isBusy = false) }
            }
        }
    }

    /** The sheet is closed: nothing that was typed stays. */
    fun forget() = answer.clearText()

    private fun refuse(failure: AuthFailure) = mutable.update { it.copy(problem = words(failure), about = answer.text.toString()) }

    internal companion object {
        fun words(failure: AuthFailure): String = when (failure) {
            AuthFailure.WrongCode -> "That code isn’t right. Check it and try again."
            AuthFailure.WrongPassword -> "That password isn’t right."
            AuthFailure.ExpiredCode -> "That code has expired. Send a new one."
            AuthFailure.CodeUsedUp, is AuthFailure.TooManyAttempts -> "Too many tries. Wait a minute and try again."
            AuthFailure.Unreachable -> failure.message
            else -> "We couldn’t confirm it’s you. Try again."
        }
    }
}
