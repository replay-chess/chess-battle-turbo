package tech.playchess.replaychess.core.designsystem.component

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * A first load that failed, in place of the screen's content. The words are `LoadFailure` of `:core:data`.
 *
 * @param waitSeconds the server asked for a pause: the button comes back when it is over
 */
@Composable
fun RcLoadFailure(
    title: String,
    message: String,
    modifier: Modifier = Modifier,
    isOffline: Boolean = false,
    waitSeconds: Int? = null,
    loading: Boolean = false,
    onRetry: () -> Unit,
) {
    val until = remember(waitSeconds) { SystemClock.elapsedRealtime() + (waitSeconds ?: 0) * 1_000L }
    val left = rememberTimeLeft(until, 250)
    val seconds by remember(left) { derivedStateOf { ((left.longValue + 999) / 1_000).toInt() } }
    RcErrorState(
        title,
        if (seconds > 0) "$message Try again in ${rcCountdown(seconds)}." else message,
        modifier,
        art = if (isOffline) RcArt.Offline else RcArt.Error500,
        icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
        action = RcAction("Try Again", icon = RcIcon.Retry, loading = loading, onClick = onRetry).takeIf { seconds == 0 },
    )
}

/** The membership card in place of a member's screen (ruling R12). The words are `MemberGate` of `:core:data`. */
@Composable
fun RcMemberGate(
    title: String,
    message: String,
    button: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    features: List<String> = emptyList(),
) {
    val colors = RcTheme.colors
    RcCard(modifier.testTag("member-gate"), padding = RcSpacing.cardPaddingHero, gap = RcSpacing.s16) {
        RcArtImage(RcArt.Membership, Modifier.align(Alignment.CenterHorizontally))
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcText(title, RcTextRole.CardSerif, Modifier.semantics { heading() }, color = colors.text)
            RcText(message, RcTextRole.Body, color = colors.textSoft)
        }
        if (features.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { features.forEach { RcFeature(it) } }
        RcButton(button, onClick, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
    }
}
