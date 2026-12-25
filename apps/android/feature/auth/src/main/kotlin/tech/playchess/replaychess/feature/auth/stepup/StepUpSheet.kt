package tech.playchess.replaychess.feature.auth.stepup

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCodeField
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcPasswordField
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.signin.LinkPair
import tech.playchess.replaychess.feature.auth.signin.StepUpMethod
import javax.inject.Inject
import javax.inject.Singleton

/** Answers `services.stepUp`: whoever asks waits here until the sheet is closed. */
@Singleton
internal class StepUpDesk @Inject constructor() : StepUp {
    class Question(val id: Int, val purpose: String) {
        val answer = CompletableDeferred<StepUpAnswer>()
    }

    private var count = 0
    private val current = MutableStateFlow<Question?>(null)
    val question: StateFlow<Question?> = current.asStateFlow()

    override suspend fun confirm(purpose: String): StepUpAnswer = withContext(Dispatchers.Main.immediate) {
        val question = Question(++count, purpose)
        // One question at a time.
        if (!current.compareAndSet(null, question)) return@withContext StepUpAnswer.Unavailable
        try {
            question.answer.await()
        } finally {
            current.value = null
        }
    }
}

/** "Confirm It’s You" (AU6), over every screen. */
@Composable
internal fun StepUpLayer(desk: StepUpDesk) {
    val question by desk.question.collectAsStateWithLifecycle()
    // The sheet still shows its question while it slides away.
    var last by remember { mutableStateOf<StepUpDesk.Question?>(null) }
    LaunchedEffect(question) { question?.let { last = it } }
    val shown = question ?: last ?: return
    RcSheet(onDismiss = { shown.answer.complete(StepUpAnswer.Cancelled) }, open = question != null, onGone = { last = null }) {
        key(shown) {
            val model = hiltViewModel<StepUpViewModel, StepUpViewModel.Factory>(key = "step-up-${shown.id}") { it.create(shown.purpose) }
            val state by model.state.collectAsStateWithLifecycle()
            LaunchedEffect(question == null) { if (question == null) model.forget() }
            LaunchedEffect(state.page) { if (state.page == StepUpPage.Confirmed) shown.answer.complete(StepUpAnswer.Confirmed) }
            StepUpContent(state, model, onUnavailable = { shown.answer.complete(StepUpAnswer.Unavailable) })
        }
    }
}

@Composable
internal fun StepUpContent(state: StepUpState, model: StepUpViewModel, onUnavailable: () -> Unit) = Column(
    Modifier.fillMaxWidth().testTag("step-up").padding(bottom = RcSpacing.s8),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
) {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcText("Confirm It’s You", RcTextRole.SectionSerif, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        RcText(state.lead, RcTextRole.Body, color = RcTheme.colors.textSoft)
    }
    when (val page = state.page) {
        StepUpPage.Loading, StepUpPage.Confirmed ->
            Box(Modifier.fillMaxWidth().heightIn(min = RcSize.codeBox), contentAlignment = Alignment.Center) { RcSpinner(size = RcSize.iconTab) }
        is StepUpPage.Failed -> {
            RcNote(page.message, tone = RcBannerTone.Bad)
            RcButton("Try Again", model::start, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
        }
        StepUpPage.Unavailable -> {
            RcNote("This account has no way to confirm it here. Sign out and sign in again, then try once more.", tone = RcBannerTone.Warn)
            RcButton("Close", onUnavailable, Modifier.fillMaxWidth(), RcButtonVariant.Secondary, RcButtonSize.Large)
        }
        StepUpPage.Choosing -> Column(Modifier.fillMaxWidth().border(RcStroke.hairline, RcTheme.colors.border)) {
            state.methods.forEach { method ->
                RcSettingsRow(method.title, { model.choose(method) }, icon = method.icon, last = method == state.methods.last())
            }
        }
        is StepUpPage.Asking -> key(page.method) { Question(page.method, state, model) }
    }
}

private val StepUpMethod.icon: RcIcon get() = if (this is StepUpMethod.EmailCode) RcIcon.Mail else RcIcon.Security

@Composable
private fun Question(method: StepUpMethod, state: StepUpState, model: StepUpViewModel) {
    val problem = state.problem?.takeIf { state.about == model.answer.text.toString() }
    val focus = remember { FocusRequester() }
    // At the start, and after a wrong answer: the field was off while the server looked at it.
    LaunchedEffect(state.isBusy) { if (!state.isBusy) focus.requestFocus() }
    val label = when (method) {
        is StepUpMethod.EmailCode, is StepUpMethod.PhoneCode, StepUpMethod.Authenticator -> "6-Digit Code"
        StepUpMethod.Password -> "Password"
        StepUpMethod.BackupCode -> "Backup Code"
    }
    val field = Modifier.testTag("step-up-answer").focusRequester(focus)
    RcField(label, error = problem) {
        when (method) {
            StepUpMethod.Password ->
                RcPasswordField(model.answer, label, field, imeAction = ImeAction.Go, error = problem, enabled = !state.isBusy, onSubmit = { model.confirm() })
            StepUpMethod.BackupCode ->
                RcTextField(model.answer, label, field, imeAction = ImeAction.Go, error = problem, enabled = !state.isBusy, onSubmit = { model.confirm() })
            else -> RcCodeField(model.answer, label, field, error = problem, enabled = !state.isBusy, onComplete = model::confirm)
        }
    }
    if (state.note != null && problem == null) RcText(state.note, RcTextRole.Ui, color = RcTheme.colors.good)
    RcButton(
        "Confirm",
        { model.confirm() },
        Modifier.fillMaxWidth().testTag("step-up-confirm"),
        size = RcButtonSize.Large,
        enabled = model.answer.text.isNotEmpty() || state.isBusy,
        loading = state.isBusy,
        loadingLabel = "Checking…",
    )
    if (method.sendsCode || state.methods.size > 1) {
        LinkPair(
            first = {
                if (method.sendsCode) {
                    RcButton(
                        "Send a New Code", model::sendAgain, variant = RcButtonVariant.Text, loading = state.isSending, loadingLabel = "Sending…",
                    )
                }
            },
            second = { if (state.methods.size > 1) RcButton("Use Another Method", model::showChoices, variant = RcButtonVariant.Text) },
        )
    }
}
