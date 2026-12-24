package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** How far a person is: one bar per step, 3 high. [step] counts from 1. */
@Composable
fun RcStepProgress(step: Int, steps: Int, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Row(
        modifier.fillMaxWidth().clearAndSetSemantics {
            contentDescription = "Step $step of $steps"
            progressBarRangeInfo = ProgressBarRangeInfo(step.toFloat(), 0f..steps.toFloat(), (steps - 1).coerceAtLeast(0))
        },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s4),
    ) {
        repeat(steps) { index ->
            Spacer(Modifier.weight(1f).height(3.dp).background(if (index < step) colors.accent else colors.border))
        }
    }
}

/**
 * The frame of every onboarding step: bar, progress, the content that scrolls, and the buttons that stay.
 *
 * @param step 0 or null: a step without progress, as Activating
 * @param label in the middle of the bar: "Step 2 of 4 · Level"
 */
@Composable
fun RcOnboardingFrame(
    label: String,
    modifier: Modifier = Modifier,
    step: Int? = null,
    steps: Int = 4,
    onBack: (() -> Unit)? = null,
    onSignOut: (() -> Unit)? = null,
    footer: @Composable ColumnScope.() -> Unit = {},
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxSize().background(colors.bg)) {
        Box(Modifier.fillMaxWidth().height(RcSize.topBar)) {
            if (onBack != null) RcBackButton(null, onBack, Modifier.align(Alignment.CenterStart))
            RcOverline(label, Modifier.align(Alignment.Center), heading = false)
            if (onSignOut != null) {
                RcButton(
                    "Sign Out",
                    onSignOut,
                    Modifier.align(Alignment.CenterEnd).padding(end = RcSpacing.screenMargin),
                    RcButtonVariant.Text,
                )
            }
        }
        if (step != null && step > 0) RcStepProgress(step, steps, Modifier.padding(horizontal = RcSpacing.screenMargin))
        Box(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = OnboardingWidth)
                    .fillMaxWidth()
                    .padding(start = RcSpacing.s16, end = RcSpacing.s16, top = 18.dp, bottom = RcSpacing.s12),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                content = content,
            )
        }
        RcBottomActions(maxWidth = OnboardingWidth, content = footer)
    }
}

private val OnboardingWidth = RcSize.readableMaxWidth + RcSpacing.s32

/** The question of a step and the line below it. */
@Composable
fun RcOnboardingTitle(title: String, modifier: Modifier = Modifier, body: String? = null) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcText(title, RcTextRole.OnboardingTitle, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        if (body != null) RcText(body, RcTextRole.Body, color = RcTheme.colors.textSoft)
    }
}
