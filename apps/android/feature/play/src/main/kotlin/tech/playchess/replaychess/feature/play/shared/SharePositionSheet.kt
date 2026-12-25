package tech.playchess.replaychess.feature.play.shared

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.support.IntentKey
import tech.playchess.replaychess.feature.play.support.LinkField
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.rememberShareLink

/** The state of one open sheet. It ends with the sheet. */
internal class SharePosition(
    private val position: PositionToShare,
    private val api: ApiClient,
    private val analytics: Analytics,
    private val scope: CoroutineScope,
    private val onPaywall: (PaywallReason) -> Unit,
) {
    val note = TextFieldState()
    var link: String? by mutableStateOf(null)
        private set
    var isCreating: Boolean by mutableStateOf(false)
        private set
    var problem: String? by mutableStateOf(null)
        private set
    private val keys = IntentKey()

    fun create() {
        if (isCreating || link != null) return
        isCreating = true
        problem = null
        val wanted = position.source.copy(note = note.text.trim().toString().ifEmpty { null })
        scope.launch {
            try {
                link = api.send(PlayApi.sharePosition(wanted, keys.keyFor(wanted))).data.url
                keys.finish()
                analytics.track("position_shared", mapOf("from" to "play_hub"))
            } catch (failed: ApiException) {
                val paywall = failed.error.paywallReason
                if (paywall != null) onPaywall(paywall) else problem = problemOf(failed.error)
            } finally {
                isCreating = false
            }
        }
    }

    companion object {
        const val NOTE_LIMIT = 140

        fun problemOf(error: ApiError): String = when {
            error.reason == "live_game" -> "You can share this position after the game ends."
            error.reason == "illegal_position" -> "This position can’t be shared."
            error.reason == "share_daily_limit" -> "You’ve shared 20 positions today. Try again tomorrow."
            error.isConnectionProblem -> "Couldn’t create the link. Check your connection and try again."
            error.status == 429 -> "Too many links at once. Wait a minute and try again."
            else -> "Couldn’t create the link. Try again."
        }
    }
}

/** PL7: opens "Share This Position" (docs/native/analysis/10, section 6.2). */
@Composable
internal fun rememberShareSheet(): (PositionToShare) -> Unit {
    val overlays = LocalRcOverlays.current
    return { position -> overlays.sheet("Share This Position") { SharePositionForm(position) } }
}

/** A note, then a link anybody can open. */
@Composable
internal fun SharePositionForm(position: PositionToShare) {
    val services = LocalAppServices.current
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val scope = rememberCoroutineScope()
    val model = remember(position) {
        SharePosition(position, services.api, services.analytics, scope) {
            overlays.closeSheet()
            navigator.showPaywall(it)
        }
    }
    val share = rememberShareLink()
    val colors = RcTheme.colors
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = RcSpacing.sheetPadding, vertical = RcSpacing.s16)
            .imePadding()
            .navigationBarsPadding(),
        Arrangement.spacedBy(RcSpacing.s16),
    ) {
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(RcSpacing.s12),
            Alignment.CenterVertically,
        ) {
            RcMiniBoard(position.fen, "", orientation = position.side, size = 96.dp)
            Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(position.title, RcTextRole.ButtonAuth, color = colors.text)
                RcText(position.note, RcTextRole.Ui, color = colors.textSoft)
            }
        }
        val link = model.link
        if (link == null) {
            RcField("Note (optional)", hint = "Links and contact details are removed.") {
                RcTextArea(model.note, "Note, optional", placeholder = "Find what I missed", limit = SharePosition.NOTE_LIMIT, minLines = 2, maxLines = 5)
            }
            WideButton(
                "Create Link",
                model::create,
                loading = model.isCreating,
                loadingLabel = HubCopy.creating(PlayTab.Friend),
            )
        } else {
            LinkField(link)
            WideButton("Share…", { share("${position.title} on ReplayChess", link) }, icon = RcIcon.Share)
        }
        model.problem?.let { RcBanner(it, tone = RcBannerTone.Bad) }
        RcText(
            "Anyone with the link can see this position. You can stop sharing it at any time.",
            RcTextRole.Caption,
            color = colors.textSoft,
        )
    }
}
