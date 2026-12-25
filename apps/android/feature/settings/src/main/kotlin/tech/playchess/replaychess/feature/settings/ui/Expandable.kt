package tech.playchess.replaychess.feature.settings.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.IntSize
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** A framed box around [ExpandableRow]s and other rows. */
@Composable
internal fun RowBox(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxWidth().background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border).padding(RcStroke.hairline),
    content = content,
)

/** A question that opens its answer below it. The whole width takes the tap. */
@Composable
internal fun ExpandableRow(
    title: String,
    isOpen: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    last: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) = Column(modifier.fillMaxWidth().rowLine(last)) {
    val still = RcTheme.reduceMotion
    val turn by animateFloatAsState(if (isOpen) 180f else 0f, RcMotion.disclosure.spec(still), label = "chevron")
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClickLabel = if (isOpen) "Close" else "Open", onClick = onToggle)
            .semantics { stateDescription = if (isOpen) "Open" else "Closed" }
            .heightIn(min = RcSize.rowSettings)
            .padding(RcSpacing.s12),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(title, RcTextRole.Button, color = RcTheme.colors.text)
            if (note != null) RcText(note, RcTextRole.Ui, color = RcTheme.colors.textSoft)
        }
        RcIconImage(RcIcon.Disclosure, Modifier.rotate(turn), tint = RcTheme.colors.textSoft)
    }
    AnimatedVisibility(
        isOpen,
        enter = expandVertically(RcMotion.disclosure.spec<IntSize>(still)) + fadeIn(RcMotion.fade.spec(still)),
        exit = shrinkVertically(RcMotion.disclosure.spec<IntSize>(still)) + fadeOut(RcMotion.fade.spec(still)),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = RcSpacing.s12).padding(bottom = RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
            content = content,
        )
    }
}
