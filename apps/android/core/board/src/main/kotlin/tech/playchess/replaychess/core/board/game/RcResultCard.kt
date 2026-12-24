package tech.playchess.replaychess.core.board.game

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcColors
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** How the game ended for the person who looks at it. */
enum class RcResultOutcome(internal val title: String) {
    Victory("Victory"),
    Defeat("Defeat"),
    Draw("Draw"),
    Cancelled("Cancelled"),
    Watched("Spectating · result"),
    ;

    internal fun color(colors: RcColors): Color = when (this) {
        Victory -> colors.good
        Defeat -> colors.bad
        Draw, Cancelled, Watched -> colors.textSoft
    }
}

/**
 * The end of a game. It takes the place of the strip under the final board, scrolls when it is too tall, and never covers
 * the board. Give it the height that is left (`Modifier.weight(1f)`).
 *
 * @param title "You won by checkmate"
 * @param method "Checkmate · move 17"
 * @param rating "Blitz 1184 → 1192 (+8)"
 * @param primary pinned at the bottom, with [actions] below it: at most three of Rematch, New Game, Share
 * @param slots in the order rating, tournament, accuracy, bank, coach, legend
 */
@Composable
fun RcResultCard(
    outcome: RcResultOutcome,
    title: String,
    modifier: Modifier = Modifier,
    method: String? = null,
    rating: String? = null,
    primary: RcAction? = null,
    actions: List<RcControl> = emptyList(),
    insets: Boolean = true,
    slots: @Composable ColumnScope.() -> Unit = {},
) {
    val colors = RcTheme.colors
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    val rest = with(LocalDensity.current) { RcSpacing.s16.roundToPx() }
    val hasMore by remember(scroll, rest) { derivedStateOf { scroll.maxValue - scroll.value > rest } }
    Column(modifier.fillMaxWidth().testTag("result-card")) {
        Box(Modifier.weight(1f, fill = false)) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(scroll).padding(RcSpacing.s16),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            ) {
                Column(
                    Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                    verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
                ) {
                    RcText(outcome.title, RcTextRole.Overline, color = outcome.color(colors))
                    RcText(title, RcTextRole.Result, Modifier.semantics { heading() }, color = colors.text)
                    if (method != null) RcText(method, RcTextRole.Body, color = colors.textSoft)
                    if (rating != null) RcText(rating, RcTextRole.Rating, color = colors.text)
                }
                slots()
            }
            if (hasMore) {
                RcButton(
                    "More Below",
                    { scope.launch { scroll.animateScrollTo(scroll.maxValue) } },
                    Modifier.align(Alignment.BottomCenter).padding(bottom = RcSpacing.s4).background(colors.surface),
                    variant = RcButtonVariant.Control,
                    size = RcButtonSize.Small,
                    trailingIcon = RcIcon.Disclosure,
                )
            }
        }
        if (primary != null || actions.isNotEmpty()) ResultActions(primary, actions, insets)
    }
}

@Composable
private fun ResultActions(primary: RcAction?, actions: List<RcControl>, insets: Boolean) {
    val colors = RcTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .then(if (insets) Modifier.navigationBarsPadding() else Modifier)
            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        if (primary != null) {
            RcButton(
                primary.label,
                primary.onClick,
                Modifier.fillMaxWidth(),
                size = RcButtonSize.Large,
                icon = primary.icon,
                enabled = primary.enabled,
                loading = primary.loading,
            )
        }
        if (actions.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                actions.forEach {
                    RcButton(
                        it.title,
                        it.onClick,
                        Modifier.weight(1f),
                        variant = RcButtonVariant.Control,
                        icon = it.icon,
                        enabled = it.enabled,
                        loading = it.loading,
                        description = it.spoken,
                    )
                }
            }
        }
    }
}
