package tech.playchess.replaychess.feature.profile.report

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcRadioCard
import tech.playchess.replaychess.core.designsystem.component.RcRadioGroup
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The one report sheet of the app (compliance U2, U4, U9). The shell draws the sheet around it. */
@Composable
internal fun ReportSheet(target: ReportTarget) {
    val model = hiltViewModel<ReportViewModel, ReportViewModel.Factory> { it.create(target) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    ReportContent(
        state, model.note,
        onChange = model::change,
        onSend = model::send,
        onBlock = {
            val name = state.form.player?.name.orEmpty()
            model.block { worked ->
                if (worked) {
                    navigator.pop()
                    overlays.toast(RcToast("$name blocked. They can’t challenge you or be paired with you.", RcToastKind.Success))
                } else {
                    overlays.toast(RcToast("Couldn’t update the block. Try again.", RcToastKind.Error))
                }
            }
        },
    )
}

@Composable
internal fun ReportContent(
    state: ReportState,
    note: TextFieldState,
    onChange: ((ReportForm) -> ReportForm) -> Unit,
    onSend: () -> Unit,
    onBlock: () -> Unit,
) = Column(
    Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .navigationBarsPadding()
        .imePadding()
        .padding(horizontal = RcSpacing.sheetPadding)
        .padding(top = RcSpacing.s4, bottom = RcSpacing.s24),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
) {
    RcText(
        if (state.sent) "Report Sent" else state.form.title,
        RcTextRole.Heading,
        Modifier.semantics {
            heading()
            if (state.sent) liveRegion = LiveRegionMode.Polite
        },
        color = RcTheme.colors.text,
    )
    when {
        !state.signedIn -> SignedOut()
        state.sent -> Thanks(state, onBlock)
        else -> Fields(state, note, onChange, onSend)
    }
}

@Composable
private fun Fields(state: ReportState, note: TextFieldState, onChange: ((ReportForm) -> ReportForm) -> Unit, onSend: () -> Unit) {
    val navigator = LocalNavigator.current
    val form = state.form
    form.subject?.let { RcText(it, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft) }
    RcField("Reason") {
        RcRadioGroup("Reason") {
            form.reasons.forEach { (reason, title) ->
                RcRadioCard(title, form.reason == reason, { onChange { it.copy(reason = reason) } })
            }
        }
    }
    if (form.takesGame && state.games.isNotEmpty()) {
        RcField("Game (optional)") {
            RcSelect(
                listOf(RcOption<String?>(null, "No game")) + ReportForm.gameLabels(state.games).map { (ref, label) -> RcOption(ref, label) },
                form.game,
                { game -> onChange { it.copy(game = game) } },
                "Game",
                placeholder = "No game",
            )
        }
    }
    RcField("Note (optional)") {
        RcTextArea(note, "Note", Modifier.testTag("report-note"), "What happened?", limit = ReportForm.NOTE_LIMIT)
    }
    state.problem?.let { RcBanner(it, tone = RcBannerTone.Bad) }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton(
            "Send Report", onSend, Modifier.fillMaxWidth().testTag("report-send"),
            size = RcButtonSize.Large, loading = state.sending, loadingLabel = "Sending…",
        )
        RcButton("Cancel", navigator::pop, Modifier.fillMaxWidth(), RcButtonVariant.Secondary, RcButtonSize.Large)
    }
}

@Composable
private fun Thanks(state: ReportState, onBlock: () -> Unit) {
    val navigator = LocalNavigator.current
    val player = state.form.player
    RcText("Thanks. We review every report.", RcTextRole.Body, color = RcTheme.colors.text)
    if (player != null && state.blocked == false) {
        RcText(
            "You can also block ${player.name}. They can’t challenge you or be paired with you, and they aren’t told.",
            RcTextRole.ButtonSecondary,
            color = RcTheme.colors.textSoft,
        )
        RcButton(
            "Block ${player.name}", onBlock, Modifier.fillMaxWidth(), RcButtonVariant.DangerOutline, RcButtonSize.Large,
            loading = state.blocking, loadingLabel = "Blocking…",
        )
    }
    RcButton("Done", navigator::pop, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
}

@Composable
private fun SignedOut() {
    val navigator = LocalNavigator.current
    RcText(
        "Sign in to send a report from the app, or write to us and we look into it.",
        RcTextRole.Body,
        color = RcTheme.colors.text,
    )
    RcButton(
        "Write to hello@playchess.tech", { navigator.openSystemURL("mailto:hello@playchess.tech?subject=Report") },
        Modifier.fillMaxWidth(), size = RcButtonSize.Large, icon = RcIcon.Mail,
    )
    RcButton(
        "Sign In",
        {
            navigator.pop()
            navigator.present(AppRoute.SignIn())
        },
        Modifier.fillMaxWidth(), RcButtonVariant.Secondary, RcButtonSize.Large,
    )
}
