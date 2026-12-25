package tech.playchess.replaychess.core.board.game

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcCountdown
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RC_TALL_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * Looking at the start position before the game: the ring with the seconds, and "I’m Ready".
 *
 * @param until when the game starts, on the clock of `SystemClock.elapsedRealtime()`
 * @param title "Study the position"; for a rematch it names the colour
 * @param note "The game starts when both are ready"
 * @param waiting takes the place of the button when [isReady]: "Waiting for knightowl_88…"
 * @param onReady null: nobody has to agree, the game starts by itself
 */
@Composable
fun RcStudyZone(
    until: Long,
    note: String,
    modifier: Modifier = Modifier,
    totalMillis: Long = 30_000,
    title: String = "Study the position",
    button: String = "I’m Ready",
    isReady: Boolean = false,
    waiting: String = "",
    onReady: (() -> Unit)? = null,
) {
    val soft = RcTheme.colors.textSoft
    val isTall = LocalDensity.current.fontScale >= RC_TALL_FONT_SCALE
    Column(
        modifier.fillMaxWidth().padding(RcSpacing.s16).testTag("study-zone"),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcText(title, RcTextRole.Overline, Modifier.semantics { heading() }, color = soft)
                if (!isTall) RcText(note, RcTextRole.Ui, color = soft)
            }
            // In a box: what is only heard must not push the button down when it comes.
            Box {
                RcCountdown(until, totalMillis, size = 40.dp, digits = RcTextRole.StatNumber)
                SpokenCountdown(until, totalMillis)
            }
        }
        if (isTall) RcText(note, RcTextRole.Ui, color = soft)
        if (isReady) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = RcSize.buttonLarge).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcSpinner(color = soft)
                RcText(waiting, RcTextRole.Body, color = soft)
            }
        } else if (onReady != null) {
            RcButton(button, onReady, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
        }
    }
}

/** TalkBack hears how long it takes half way and near the end, not every second. */
@Composable
private fun SpokenCountdown(until: Long, totalMillis: Long) {
    var text by remember(until) { mutableStateOf<String?>(null) }
    LaunchedEffect(until, totalMillis) {
        for (mark in listOf(totalMillis / 2, 5_000L)) {
            val wait = until - mark - SystemClock.elapsedRealtime()
            if (wait < 0) continue
            delay(wait)
            text = "${mark / 1000} seconds left"
        }
    }
    text?.let {
        Spacer(
            Modifier.size(1.dp).semantics {
                contentDescription = it
                liveRegion = LiveRegionMode.Polite
            },
        )
    }
}

/**
 * What happens under the board when it is not simply the game: "Opponent disconnected", "Reconnecting…", "Make your first
 * move".
 *
 * @param until a ring counts down to it, on the clock of `SystemClock.elapsedRealtime()`
 * @param loading a turning ring in its place, when nothing is known
 * @param isWarning the rings are amber
 */
@Composable
fun RcGameZone(
    title: String,
    modifier: Modifier = Modifier,
    note: String? = null,
    until: Long? = null,
    totalMillis: Long = 30_000,
    loading: Boolean = false,
    isWarning: Boolean = true,
    action: RcAction? = null,
) {
    val colors = RcTheme.colors
    val isTall = LocalDensity.current.fontScale >= RC_TALL_FONT_SCALE
    Column(modifier.fillMaxWidth().padding(RcSpacing.s16).testTag("game-zone"), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            if (until != null) {
                RcCountdown(until, totalMillis, color = if (isWarning) colors.warn else colors.accent)
            } else if (loading) {
                Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
                    RcSpinner(size = 24.dp, color = if (isWarning) colors.warn else colors.textSoft)
                }
            }
            Column(
                Modifier.weight(1f).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s2),
            ) {
                RcText(title, RcTextRole.Button, color = colors.text)
                if (note != null && !isTall) RcText(note, RcTextRole.Ui, color = colors.textSoft)
            }
        }
        if (note != null && isTall) {
            RcText(note, RcTextRole.Ui, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = colors.textSoft)
        }
        if (action != null) {
            RcButton(action.label, action.onClick, Modifier.fillMaxWidth(), icon = action.icon, enabled = action.enabled, loading = action.loading)
        }
    }
}

/** "Check · block, capture or move the king": one sentence under the board. */
@Composable
fun RcStatusLine(text: String, modifier: Modifier = Modifier, isUrgent: Boolean = false) {
    RcText(
        text,
        RcTextRole.Ui,
        modifier.fillMaxWidth().padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s8).semantics { liveRegion = LiveRegionMode.Polite },
        color = if (isUrgent) RcTheme.colors.bad else RcTheme.colors.textSoft,
        textAlign = TextAlign.Center,
    )
}

/**
 * "Viewing 11.Bxb5+ · clock running" while an earlier position is on the board.
 *
 * @param isFlashing a move arrived in the meantime
 */
@Composable
fun RcViewingBar(text: String, onBack: () -> Unit, modifier: Modifier = Modifier, isFlashing: Boolean = false) {
    val colors = RcTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .background(colors.accent)
            .heightIn(min = RcSize.touchTarget)
            .padding(start = RcSpacing.s16, end = RcSpacing.s8)
            .testTag("viewing-bar"),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (isFlashing) PulsingDot(colors.onAccent)
        RcText(text, RcTextRole.UiStrong, Modifier.weight(1f), color = colors.onAccent)
        // Its own button: every variant of RcButton is made for a light or dark page, not for the accent.
        Box(
            Modifier
                .clickable(role = Role.Button, onClick = onBack)
                .heightIn(min = RcSize.buttonSmall)
                .border(RcStroke.hairline, colors.onAccent.copy(alpha = 0.45f))
                .padding(horizontal = RcSpacing.s12),
            contentAlignment = Alignment.Center,
        ) {
            RcText("Back to Live", RcTextRole.ButtonSecondary, color = colors.onAccent, maxLines = 1)
        }
    }
}
