package tech.playchess.replaychess.feature.review.share

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.model.NewSharedPosition
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.rememberCopies
import tech.playchess.replaychess.feature.review.shared.rememberShareLink

/** One position of a game. */
internal data class SharedPlace(
    val gameRef: String,
    /** The position after this ply; -1 is the start. */
    val ply: Int,
    val fen: String,
    val orientation: Side,
    val subtitle: String,
)

private sealed interface LinkPhase {
    data object Idle : LinkPhase

    data object Creating : LinkPhase

    data class Ready(val url: String) : LinkPhase

    data class Failed(val message: String) : LinkPhase
}

/** "Share this position": a link to one position of the game. Nothing is public before the button is pressed. */
@Composable
internal fun SharePositionSheet(place: SharedPlace, onDismiss: () -> Unit) = RcSheet(onDismiss, title = "Share this position") {
    val services = LocalAppServices.current
    val colors = RcTheme.colors
    val scope = rememberCoroutineScope()
    val note = rememberTextFieldState()
    val key = remember { newIdempotencyKey() }
    val copies = rememberCopies()
    val share = rememberShareLink()
    var phase by remember { mutableStateOf<LinkPhase>(LinkPhase.Idle) }
    Column(Modifier.padding(bottom = RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Row(
            Modifier.semantics(mergeDescendants = true) { },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcMiniBoard(place.fen, "", orientation = place.orientation, size = RcBoardTokens.miniMax.dp)
            RcText(place.subtitle, RcTextRole.Ui, Modifier.weight(1f), color = colors.textSoft)
        }
        val now = phase
        if (now is LinkPhase.Ready) {
            SelectionContainer { RcText(ShareText.shown(now.url), RcTextRole.MoveReview, color = colors.text) }
            val isCopied = copies.last != null
            RcButton(
                if (isCopied) "Link Copied" else "Copy Link",
                { copies.copy(now.url, "Link") },
                Modifier.fillMaxWidth(),
                size = RcButtonSize.Large,
                icon = if (isCopied) RcIcon.Selected else RcIcon.CopyLink,
            )
            RcButton(
                "Share…",
                { share("A position from my game on Replay Chess", now.url) },
                Modifier.fillMaxWidth(),
                variant = RcButtonVariant.Secondary,
                size = RcButtonSize.Large,
                icon = RcIcon.Share,
            )
        } else {
            RcTextArea(note, "Note, optional", placeholder = "Find what I missed", limit = MAX_NOTE)
            if (now is LinkPhase.Failed) RcBanner(now.message, tone = RcBannerTone.Bad)
            RcButton(
                "Create Link",
                {
                    phase = LinkPhase.Creating
                    scope.launch {
                        val position = NewSharedPosition(
                            sourceGameRef = place.gameRef,
                            sourcePly = place.ply + 1,
                            note = note.text.trim().toString().ifEmpty { null },
                        )
                        phase = try {
                            LinkPhase.Ready(services.api.send(PlayApi.sharePosition(position, key)).data.url)
                        } catch (e: ApiException) {
                            LinkPhase.Failed(positionProblem(e.error))
                        }
                        if (phase is LinkPhase.Ready) services.analytics.track("position_shared", mapOf("source" to "review"))
                    }
                },
                Modifier.fillMaxWidth(),
                size = RcButtonSize.Large,
                icon = RcIcon.Share,
                loading = now == LinkPhase.Creating,
                loadingLabel = "Creating Link…",
            )
        }
        RcText("Anyone with the link can see this position. You can stop sharing it at any time.", RcTextRole.Ui, color = colors.textSoft)
    }
}

private const val MAX_NOTE = 140

internal fun positionProblem(error: ApiError): String = when {
    error.isConnectionProblem -> "You’re offline. Try again when you’re back."
    error.code == ApiErrorCode.CONFLICT -> "You can share this position after the game ends."
    error.code == ApiErrorCode.VALIDATION_FAILED || error.code == ApiErrorCode.ILLEGAL_POSITION -> "This position can’t be shared."
    error.code == ApiErrorCode.RATE_LIMITED -> "You’ve shared 20 positions today. Try again tomorrow."
    else -> "Couldn’t create the link. Try again."
}
