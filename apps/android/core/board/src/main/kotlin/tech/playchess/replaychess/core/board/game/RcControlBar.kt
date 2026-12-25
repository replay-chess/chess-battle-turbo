package tech.playchess.replaychess.core.board.game

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcToastInset
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * One button of a bar under the board.
 *
 * @param isOn its menu or mode is open
 * @param spoken when TalkBack should say more than the title: "More: Resign, Flip Board"
 */
class RcControl(
    val title: String,
    val icon: RcIcon,
    val isOn: Boolean = false,
    val enabled: Boolean = true,
    val loading: Boolean = false,
    val spoken: String? = null,
    val onClick: () -> Unit,
)

/**
 * The bar at the bottom of a game: columns of the same width, an icon over its name.
 *
 * @param insets its ground goes on under the gesture bar of the system
 */
@Composable
fun RcControlBar(controls: List<RcControl>, modifier: Modifier = Modifier, insets: Boolean = true) {
    val colors = RcTheme.colors
    RcToastInset(RcSize.controlBar)
    Row(
        modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .then(if (insets) Modifier.navigationBarsPadding() else Modifier)
            .height(RcSize.controlBar)
            .testTag("control-bar"),
    ) {
        controls.forEach { Control(it, Modifier.weight(1f)) }
    }
}

@Composable
private fun Control(control: RcControl, modifier: Modifier) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val isPressed by source.collectIsPressedAsState()
    val fill = when {
        control.isOn -> colors.accent
        isPressed -> colors.fill
        else -> colors.bg
    }
    val ink = when {
        !control.enabled -> colors.textDisabled
        control.isOn -> colors.onAccent
        else -> colors.text
    }
    Column(
        modifier
            .fillMaxHeight()
            .background(fill)
            .clickable(source, indication = null, enabled = control.enabled && !control.loading, role = Role.Button, onClick = control.onClick)
            .semantics {
                if (control.isOn) selected = true
                control.spoken?.let { contentDescription = it }
            }
            .padding(horizontal = RcSpacing.s4),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s4, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(RcSize.iconControlBar), contentAlignment = Alignment.Center) {
            if (control.loading) RcSpinner(color = ink) else RcIconImage(control.icon, size = RcSize.iconControlBar, tint = ink)
        }
        RcText(control.title, RcTextRole.ControlLabel, color = ink, maxLines = 1)
    }
}

/**
 * The bar of a review: small buttons around the one that goes on. With large text that one has a line of its own, so that its
 * words do not break inside.
 */
@Composable
fun RcReviewBar(
    primary: RcAction,
    modifier: Modifier = Modifier,
    leading: List<RcControl> = emptyList(),
    trailing: List<RcControl> = emptyList(),
    insets: Boolean = true,
) {
    val colors = RcTheme.colors
    val isTall = LocalDensity.current.fontScale >= TALL_FROM && leading.size + trailing.size > 0
    RcToastInset(if (isTall) RcSize.reviewBar * 2 else RcSize.reviewBar)
    val button = @Composable { width: Modifier ->
        RcButton(
            primary.label,
            primary.onClick,
            width,
            size = RcButtonSize.Large,
            icon = primary.icon,
            enabled = primary.enabled,
            loading = primary.loading,
        )
    }
    Column(
        modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .then(if (insets) Modifier.navigationBarsPadding() else Modifier)
            .heightIn(min = RcSize.reviewBar)
            .padding(horizontal = RcSpacing.screenMargin, vertical = if (isTall) RcSpacing.s8 else RcSpacing.s4)
            .testTag("review-bar"),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.targetGap, Alignment.CenterVertically),
    ) {
        if (isTall) button(Modifier.fillMaxWidth())
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.targetGap), verticalAlignment = Alignment.CenterVertically) {
            leading.forEach { SmallControl(it) }
            if (isTall) Spacer(Modifier.weight(1f)) else button(Modifier.weight(1f))
            trailing.forEach { SmallControl(it) }
        }
    }
}

/** From this font scale on, three small buttons leave too little width for a label. */
private const val TALL_FROM = 1.4f

@Composable
private fun SmallControl(control: RcControl) = RcIconButton(
    control.icon,
    control.spoken ?: control.title,
    variant = RcIconButtonVariant.Outline,
    enabled = control.enabled,
    on = control.isOn,
    loading = control.loading,
    onClick = control.onClick,
)
