package tech.playchess.replaychess.feature.coach

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.board.game.RcCoachMark
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** SY10: before the first question. Who writes the answers, what is sent and why. Nothing goes out before "Allow". */
@Composable
internal fun CoachConsent(isOpen: Boolean, onAllow: () -> Unit, onDecline: () -> Unit, onPrivacy: () -> Unit, onDismiss: () -> Unit, onGone: () -> Unit) =
    RcSheet(
        onDismiss,
        Modifier.testTag("coach-consent"),
        title = "Before You Ask the Coach",
        open = isOpen,
        onGone = onGone,
        footer = {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterHorizontally) {
                RcButton("Allow", onAllow, Modifier.fillMaxWidth().testTag("coach-allow"), size = RcButtonSize.Large)
                RcButton(
                    "Not Now",
                    onDecline,
                    Modifier.fillMaxWidth().testTag("coach-not-now"),
                    variant = RcButtonVariant.Secondary,
                    size = RcButtonSize.Large,
                )
            }
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            Row(Modifier.semantics(mergeDescendants = true) { }, Arrangement.spacedBy(RcSpacing.s12)) {
                RcCoachMark(size = RcSize.avatarM)
                RcText(
                    "The coach’s answers are written by an AI model. We reach it through a company called OpenRouter.",
                    RcTextRole.Body,
                    Modifier.weight(1f),
                    color = RcTheme.colors.text,
                )
            }
            Fact("What is sent", "The position, the moves of the game, the engine’s evaluation and your question. Not your name or your email.")
            Fact("Why", "So the coach can explain that position. We check every answer with a chess engine before you see it.")
            Fact("Your choice", "You can change this at any time in Settings. Reviews work without the coach.")
            RcButton("Privacy Policy", onPrivacy, variant = RcButtonVariant.Text)
        }
    }

@Composable
private fun Fact(title: String, text: String) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
    RcOverline(title)
    RcText(text, RcTextRole.ButtonSecondary, Modifier.padding(top = RcSpacing.s2), color = RcTheme.colors.text)
}
