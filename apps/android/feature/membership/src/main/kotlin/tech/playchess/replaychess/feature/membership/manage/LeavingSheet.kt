package tech.playchess.replaychess.feature.membership.manage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.data.model.CancelFeedback
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcRadioCard
import tech.playchess.replaychess.core.designsystem.component.RcRadioGroup
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.membership.Days

/** Leaving a membership from the website, with a pause as the other way (PR15). */
@Composable
internal fun LeavingSheet(state: MembershipState, model: MembershipViewModel) {
    // The sheet keeps its page while it slides away.
    var last by remember { mutableStateOf<Leaving?>(null) }
    LaunchedEffect(state.leaving) { state.leaving?.let { last = it } }
    val shown = state.leaving ?: last ?: return
    RcSheet(
        onDismiss = model::stopLeaving,
        title = shown.step ?: "Membership",
        dismissible = !shown.isWorking,
        open = state.leaving != null,
        onGone = { last = null },
    ) { LeavingContent(shown, model) }
}

@Composable
internal fun LeavingContent(leaving: Leaving, model: MembershipViewModel) {
    val comment = rememberTextFieldState()
    val days = model.days
    val end = days.long(leaving.view.periodEnd)
    val trialEnd = days.short(leaving.view.trial.endsAt ?: leaving.view.periodEnd)
    Column(Modifier.fillMaxWidth().testTag("cancel-sheet"), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        RcText(leaving.title, RcTextRole.SectionSerif, Modifier.semantics { heading() }.testTag("cancel-title"), color = RcTheme.colors.text)
        when (leaving.page) {
            Leaving.Page.Trial -> Words(
                "Your trial ends on $trialEnd. You won’t be charged. Your games and saved mistakes stay in your account. This is your one " +
                    "free trial, so you can’t start another.",
            )
            Leaving.Page.Offer -> {
                Words(
                    "If you cancel, your membership stays until $end. After that your games and saved mistakes stay, but new games aren’t " +
                        "analysed, and puzzles and the coach stop.",
                )
                PauseCard(leaving, days, model)
            }
            Leaving.Page.Reason -> {
                RcRadioGroup("What is the main reason?") {
                    RcText("What is the main reason?", RcTextRole.Button, Modifier.semantics { heading() }, color = RcTheme.colors.text)
                    Column(Modifier.padding(top = RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                        CancelFeedback.entries.forEach { reason ->
                            RcRadioCard(
                                reason.title,
                                leaving.reason == reason,
                                { model.pick(reason) },
                                Modifier.testTag("cancel-reason-${reason.key}"),
                                enabled = !leaving.isWorking,
                            )
                        }
                    }
                }
                RcField("Anything we should know? (optional)") {
                    RcTextArea(
                        comment,
                        "Anything we should know?",
                        placeholder = "What would have kept you?",
                        limit = MembershipViewModel.LONGEST_COMMENT,
                        enabled = !leaving.isWorking,
                    )
                }
                RcText(
                    if (leaving.isTrial) {
                        "Your trial ends on $trialEnd. You won’t be charged."
                    } else {
                        "You keep your membership until $end. Nothing more is charged."
                    },
                    RcTextRole.Ui,
                    color = RcTheme.colors.textSoft,
                )
            }
            Leaving.Page.Done -> Words(
                if (leaving.isTrial) {
                    "Your trial ends on $trialEnd. You won’t be charged. Until then everything works as before."
                } else {
                    "Your membership ends on ${days.long(leaving.changed?.periodEnd ?: leaving.view.periodEnd)}. Until then everything works " +
                        "as before. You can resume it here with one tap."
                },
            )
            Leaving.Page.Paused -> {
                val until = leaving.changed?.pause?.until?.let(days::short) ?: days.short(days.monthLater(leaving.view.periodEnd))
                Words(
                    "Paused until $until. No charge in ${days.month(leaving.view.periodEnd)}. Your Mistake Bank and history stay as they are.",
                )
            }
        }
        leaving.problem?.let {
            RcNote(
                it, Modifier.testTag("cancel-problem").semantics { liveRegion = LiveRegionMode.Polite }, tone = RcBannerTone.Bad,
            )
        }
        Buttons(leaving, model) { comment.text.toString() }
    }
}

@Composable
private fun Words(text: String) = RcText(text, RcTextRole.Body, color = RcTheme.colors.text)

@Composable
private fun PauseCard(leaving: Leaving, days: Days, model: MembershipViewModel) {
    val end = leaving.view.periodEnd
    RcCard(Modifier.fillMaxWidth(), gap = RcSpacing.sheetGap) {
        RcText("Pause for a month", RcTextRole.ButtonAuth, color = RcTheme.colors.text)
        RcText(
            "No charge in ${days.month(end)}. Everything resumes on ${days.short(days.monthLater(end))}.", RcTextRole.Ui, color = RcTheme.colors.textSoft,
        )
        RcButton(
            "Pause Instead",
            model::pause,
            Modifier.fillMaxWidth().testTag("cancel-pause"),
            RcButtonVariant.Secondary,
            loading = leaving.isWorking,
            loadingLabel = "Pausing…",
        )
    }
}

@Composable
private fun Buttons(leaving: Leaving, model: MembershipViewModel, comment: () -> String) = Column(
    Modifier.fillMaxWidth().padding(bottom = RcSpacing.s8),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    if (leaving.page == Leaving.Page.Done || leaving.page == Leaving.Page.Paused) {
        RcButton("Back to Membership", model::stopLeaving, Modifier.fillMaxWidth().testTag("cancel-done"), size = RcButtonSize.Large)
        return@Column
    }
    RcButton(
        if (leaving.isTrial) "Keep My Trial" else "Keep Membership",
        model::stopLeaving,
        Modifier.fillMaxWidth().testTag("cancel-keep"),
        size = RcButtonSize.Large,
        enabled = !leaving.isWorking,
    )
    if (leaving.page == Leaving.Page.Reason) {
        RcButton(
            "Confirm Cancel",
            { model.cancel(comment()) },
            Modifier.fillMaxWidth().testTag("cancel-confirm"),
            RcButtonVariant.DangerOutline,
            RcButtonSize.Large,
            enabled = leaving.reason != null,
            loading = leaving.isWorking,
            loadingLabel = "Cancelling…",
        )
    } else {
        RcButton(
            "Continue to Cancel", model::goOnLeaving, Modifier.testTag("cancel-continue"), RcButtonVariant.Text, enabled = !leaving.isWorking,
        )
    }
}
