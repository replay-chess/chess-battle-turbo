package tech.playchess.replaychess.feature.play.support

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.feature.play.hub.HubCopy

/** What went wrong with the last tap. */
@Composable
internal fun GameProblemNote(problem: GameProblem?, onOpenGame: (String) -> Unit) {
    when (problem) {
        null -> Unit
        is GameProblem.Text -> RcBanner(problem.text, tone = RcBannerTone.Bad)
        is GameProblem.LiveGame -> RcBanner(
            HubCopy.LIVE_GAME_FIRST,
            tone = RcBannerTone.Bad,
            actionLabel = QueueCopy.RETURN_TO_GAME,
            onAction = { onOpenGame(problem.gameRef) },
        )
        is GameProblem.Wait -> RcBanner(HubCopy.rateLimited(secondsLeft(problem.until)), tone = RcBannerTone.Warn)
    }
}

/** A few lines of the person's own words. */
@Composable
internal fun NoteField(state: TextFieldState, label: String, placeholder: String, limit: Int, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val isFocused by source.collectIsFocusedAsState()
    BasicTextField(
        state,
        modifier.fillMaxWidth().semantics { contentDescription = label },
        inputTransformation = InputTransformation.maxLength(limit),
        textStyle = RcTheme.type.style(RcTextRole.Input).copy(color = colors.text),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        lineLimits = TextFieldLineLimits.MultiLine(minHeightInLines = 2, maxHeightInLines = 5),
        interactionSource = source,
        cursorBrush = SolidColor(colors.accent),
        decorator = { field ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 72.dp)
                    .background(colors.surface)
                    .border(if (isFocused) RcStroke.rule else RcStroke.hairline, if (isFocused) colors.accent else colors.borderInput)
                    .padding(RcSpacing.inputPadding),
            ) {
                if (state.text.isEmpty()) RcText(placeholder, RcTextRole.Input, color = colors.textMuted)
                field()
            }
        },
    )
}
