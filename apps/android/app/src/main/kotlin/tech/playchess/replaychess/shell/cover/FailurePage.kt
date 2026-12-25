package tech.playchess.replaychess.shell.cover

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcFallenKing
import tech.playchess.replaychess.core.designsystem.component.RcIconDisc
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcCountdown
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** What to say when something could not be loaded (`02` section 1.5). [waitSeconds]: asking again before that makes no sense. */
internal data class FailureText(
    val title: String,
    val message: String,
    /** The connection is the reason, and not our server. */
    val isConnection: Boolean = false,
    val waitSeconds: Int? = null,
) {
    companion object {
        /**
         * @param subject "Your Account"
         * @param attempts how often it has failed in a row
         */
        fun of(error: ApiError, subject: String, attempts: Int, isOffline: Boolean): FailureText = when {
            isOffline || error.code == ApiErrorCode.OFFLINE ->
                FailureText("Needs a Connection", "$subject loads when you’re back online.", isConnection = true)
            error.code == ApiErrorCode.RATE_LIMITED || error.code == ApiErrorCode.FAIR_USE_LIMIT -> FailureText(
                "Slow Down a Little",
                "There were a lot of requests from this connection in a short time.",
                waitSeconds = error.retryAfterSeconds ?: USUAL_WAIT,
            )
            error.code == ApiErrorCode.NETWORK || error.code == ApiErrorCode.TIMEOUT ->
                FailureText("$subject Didn’t Load", "The connection is slow or broke off. Try again.", isConnection = true)
            else -> FailureText(
                "$subject Didn’t Load",
                if (attempts < 2) "Trying again usually fixes it." else "Still not working. Try again in a minute.",
                waitSeconds = error.retryAfterSeconds,
            )
        }

        private const val USUAL_WAIT = 30
    }
}

/** Signed in, but the server does not answer, and nothing about the person is on this phone. */
@Composable
internal fun NoAccountPage(error: ApiError, isOffline: Boolean, isSigningOut: Boolean, onSignOut: () -> Unit) {
    val services = LocalAppServices.current
    val scope = rememberCoroutineScope()
    var attempts by remember { mutableIntStateOf(1) }
    var isTrying by remember { mutableStateOf(false) }
    val retry: () -> Unit = {
        if (!isTrying) {
            isTrying = true
            scope.launch {
                services.session.refresh()
                attempts++
                isTrying = false
            }
        }
    }
    val signOut: @Composable () -> Unit = {
        RcButton(
            if (isSigningOut) "Signing Out…" else "Sign Out", onSignOut,
            variant = RcButtonVariant.Text, enabled = !isSigningOut,
        )
    }
    if (error.detail("kind") == "unverified_email") {
        FailurePage(
            title = "Confirm Your Email",
            message = "Open the link or the code in the email we sent you. Then try again here.",
            picture = { RcIconDisc(RcIcon.Mail) },
        ) {
            RcButton("Try Again", retry, size = RcButtonSize.Large, icon = RcIcon.Retry, loading = isTrying)
            signOut()
        }
        return
    }
    val text = FailureText.of(error, "Your Account", attempts, isOffline)
    // Back online: nobody has to press the button.
    LaunchedEffect(isOffline) { if (!isOffline && error.code == ApiErrorCode.OFFLINE) retry() }
    val left = rememberSecondsLeft(error, text.waitSeconds)
    FailurePage(
        overline = when {
            text.isConnection -> null
            text.waitSeconds != null && error.status == TOO_MANY -> "Too many requests"
            else -> "Error on our side"
        },
        title = text.title,
        message = text.message,
        picture = {
            when {
                text.isConnection && RcArt.Offline.isAvailable -> RcArtImage(RcArt.Offline)
                text.isConnection -> RcIconDisc(RcIcon.Offline)
                RcArt.Error500.isAvailable -> RcArtImage(RcArt.Error500)
                else -> RcFallenKing()
            }
        },
    ) {
        if (!text.isConnection) error.requestId?.let { EventId(it) }
        RcButton(
            if (left > 0) "Try Again in ${rcCountdown(left)}" else "Try Again", retry,
            size = RcButtonSize.Large, icon = RcIcon.Retry, enabled = left == 0, loading = isTrying,
        )
        signOut()
    }
}

/** Counts down from [seconds] once for every [error]. */
@Composable
private fun rememberSecondsLeft(error: ApiError, seconds: Int?): Int {
    var left by remember(error) { mutableIntStateOf(seconds ?: 0) }
    LaunchedEffect(error) {
        while (left > 0) {
            delay(1_000)
            left--
        }
    }
    return left
}

/** The number to give when somebody writes about the failure. */
@Composable
private fun EventId(id: String) {
    val context = LocalContext.current
    val overlays = LocalRcOverlays.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), itemVerticalAlignment = Alignment.CenterVertically) {
        RcText("Event ID ${id.substringAfterLast('_').take(ID_SHOWN)}", RcTextRole.MoveReview, color = RcTheme.colors.textSoft)
        RcButton(
            "Copy",
            {
                context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Event ID", id))
                // Newer systems say so themselves.
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) overlays.toast(RcToast("Event ID copied.", RcToastKind.Success))
            },
            variant = RcButtonVariant.Text,
            icon = RcIcon.Copy,
        )
    }
}

/** A page in the middle of the window: the picture, what happened, and the ways on. */
@Composable
internal fun FailurePage(
    title: String,
    message: String,
    modifier: Modifier = Modifier,
    overline: String? = null,
    picture: @Composable () -> Unit = { RcFallenKing() },
    ways: @Composable ColumnScope.() -> Unit,
) {
    val colors = RcTheme.colors
    // No room for a picture on a phone that lies on its side.
    val hasPicture = LocalWindowInfo.current.containerDpSize.height >= PictureNeeds
    Column(
        modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .safeDrawingPadding()
            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s24),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s16, Alignment.CenterVertically),
    ) {
        if (hasPicture) picture()
        Column(
            Modifier.widthIn(max = RcSize.readableMaxWidth).semantics { liveRegion = LiveRegionMode.Polite },
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        ) {
            overline?.let { RcText(it, RcTextRole.Overline, color = colors.textSoft, textAlign = TextAlign.Center) }
            RcText(title, RcTextRole.EmptyPage, Modifier.semantics { heading() }, color = colors.text, textAlign = TextAlign.Center)
            RcText(message, RcTextRole.Body, color = colors.textSoft, textAlign = TextAlign.Center)
        }
        Column(
            Modifier.widthIn(max = RcSize.readableMaxWidth),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
            content = ways,
        )
    }
}

private val PictureNeeds = 480.dp
private const val ID_SHOWN = 12
private const val TOO_MANY = 429
