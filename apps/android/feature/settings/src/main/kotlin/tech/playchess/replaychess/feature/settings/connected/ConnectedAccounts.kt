package tech.playchess.replaychess.feature.settings.connected

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.AccountLookup
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.LinkedAccount
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCheckbox
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcLink
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.HostedSheet
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch
import tech.playchess.replaychess.feature.settings.ui.SheetHost
import tech.playchess.replaychess.feature.settings.ui.Words
import tech.playchess.replaychess.feature.settings.ui.rememberServerNow

/** `11` section 6: Chess.com and Lichess, their imports, linking and unlinking. */
@Composable
internal fun ConnectedAccounts() {
    val model = hiltViewModel<ConnectedViewModel>()
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    val owner = LocalLifecycleOwner.current
    FollowLoad(model.accounts)
    LaunchedEffect(model) {
        model.messages.collect { overlays.toast(RcToast(it.text, if (it.isGood) RcToastKind.Success else RcToastKind.Error)) }
    }
    LaunchedEffect(model, state.isImporting, owner) {
        if (state.isImporting) owner.repeatOnLifecycle(Lifecycle.State.STARTED) { model.follow() }
    }
    LifecycleResumeEffect(model) {
        model.resumed()
        onPauseOrDispose {}
    }
    ConnectedContent(state, model)
}

@Composable
private fun ConnectedContent(state: ConnectedState, model: ConnectedViewModel) {
    val navigator = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val leaving = remember { SheetHost<AccountProvider>() }
    var busy by remember { mutableStateOf(false) }
    val counts = state.accounts.any { it.nextAllowedSyncAt != null } || state.chessCom.retryAt != null
    val failure = LoadFailure.of(state.load, "your accounts")
    val now by rememberServerNow(if (counts) 1_000 else 30_000)
    RcPullToRefresh({ model.accounts.load(fresh = true) }) {
        SettingsPage("Connected Accounts", Modifier.testTag("connected"), gap = RcSpacing.s12) {
            Hint("Linked games feed your reviews, Mistake Bank and weakness profile. Importing never posts anything.")
            when {
                failure != null -> RcLoadFailure(
                    failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds,
                    loading = state.load.isLoading, onRetry = { scope.launch { model.accounts.load() } },
                )
                state.load.value == null -> RcSkeletonRegion {
                    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                        repeat(2) { RcSkeleton(Modifier.fillMaxWidth().height(206.dp)) }
                    }
                }
                else -> listOf(AccountProvider.ChessCom, AccountProvider.Lichess).forEach { provider ->
                    val account = state.account(provider)
                    if (account != null) {
                        LinkedCard(
                            account, ConnectedCard.of(account, now, provider in state.starting, provider in state.linkedNow), now,
                            onSync = { model.sync(provider) }, onAuto = { model.setAutoImport(provider, it) },
                            onHelp = { navigator.push(AppRoute.Help()) }, onDisconnect = { leaving.show(provider) },
                        )
                    } else {
                        ProviderCard(provider, "Not linked", "Off", RcTone.Neutral) {
                            if (provider == AccountProvider.ChessCom) {
                                ChessComForm(state.chessCom, model.name, now, model::typed, model::lookUp, model::link, model::forgetFound)
                            } else {
                                LichessForm(state.lichess) { model.connectLichess(context) }
                            }
                        }
                    }
                }
            }
        }
    }
    HostedSheet(leaving, { "Disconnect" }, locked = busy) { provider ->
        Disconnect(provider, state.account(provider)?.importedCount ?: 0, busy, onCancel = leaving::close) { deleteGames ->
            busy = true
            scope.launch {
                val gone = model.unlink(provider, deleteGames)
                busy = false
                if (gone) leaving.close()
            }
        }
    }
}

@Composable
private fun Hint(text: String) = RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)

/** The frame of a card: which site, whose account, how it is doing. */
@Composable
private fun ProviderCard(provider: AccountProvider, title: String, tag: String, tone: RcTone, content: @Composable ColumnScope.() -> Unit) =
    RcCard(Modifier.fillMaxWidth().testTag("connected-${provider.key}"), gap = RcSpacing.s12) {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            RcTag(provider.title, style = RcTagStyle.Medium)
            RcText(
                title, RcTextRole.Button, Modifier.weight(1f).semantics { heading() },
                color = RcTheme.colors.text, maxLines = 1,
            )
            RcTag(tag, tone = tone)
        }
        content()
    }

@Composable
private fun LinkedCard(
    account: LinkedAccount,
    card: ConnectedCard,
    now: Long,
    onSync: () -> Unit,
    onAuto: (Boolean) -> Unit,
    onHelp: () -> Unit,
    onDisconnect: () -> Unit,
) = ProviderCard(account.provider, account.username, card.phase.tag, card.phase.tone) {
    val colors = RcTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
        RcAvatarView(account.username, Modifier.clearAndSetSemantics {}, RcSize.touchTarget)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            if (card.ratings != null) RcText(card.ratings, RcTextRole.Rating, color = colors.text)
            RcText(card.line, RcTextRole.Ui, color = colors.textSoft)
        }
    }
    card.progress?.let { progress ->
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcProgressBar(progress.share ?: 0f, progress.label)
            RcText(progress.label, RcTextRole.TagMedium, Modifier.clearAndSetSemantics {}, color = colors.textSoft)
        }
    }
    when (card.phase) {
        ConnectedCard.Phase.Limited -> {
            val left = ((ConnectedCard.millis(account.nextAllowedSyncAt) ?: now) - now + 999) / 1_000
            RcBanner("${account.provider.title} is limiting requests. You can sync again in ${Words.clock(left)}.", tone = RcBannerTone.Warn)
        }
        ConnectedCard.Phase.Failed ->
            RcBanner(card.notice.orEmpty(), tone = RcBannerTone.Bad, actionLabel = "Try Again", onAction = onSync)
        ConnectedCard.Phase.Skipped -> RcBanner(card.notice.orEmpty(), actionLabel = "Why?", onAction = onHelp)
        ConnectedCard.Phase.Closed, ConnectedCard.Phase.Gone -> RcBanner(card.notice.orEmpty(), tone = RcBannerTone.Bad)
        ConnectedCard.Phase.Waiting -> RcBanner(card.notice.orEmpty())
        ConnectedCard.Phase.Linked, ConnectedCard.Phase.Syncing -> Unit
    }
    SettingsSwitch(
        "Import new games every day", account.autoImport, onAuto, Modifier.testTag("auto-${account.provider.key}"),
        note = "About 3 a.m. your time", last = true,
    )
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        if (card.offersSync) {
            val syncing = card.phase == ConnectedCard.Phase.Syncing
            RcButton(
                "Sync Now", onSync, Modifier.testTag("sync-${account.provider.key}"), RcButtonVariant.Secondary, icon = RcIcon.Retry,
                enabled = card.canSync || syncing, loading = syncing, loadingLabel = "Syncing…",
                description = "Sync ${account.provider.title} now",
            )
        }
        RcLink(
            "Disconnect", onDisconnect, Modifier.testTag("disconnect-${account.provider.key}"), RcTextRole.ButtonSecondary, colors.bad,
        )
    }
}

@Composable
private fun ChessComForm(
    state: ChessComState,
    name: TextFieldState,
    now: Long,
    onTyped: () -> Unit,
    onLookUp: () -> Unit,
    onLink: () -> Unit,
    onNotMe: () -> Unit,
) {
    LaunchedEffect(name) { snapshotFlow { name.text.toString() }.drop(1).collect { onTyped() } }
    Hint("Enter your Chess.com username. We read your public games; you never share a password.")
    if (state.found != null) return Found(state.found, state.isLinking, onLink, onNotMe)
    val left = ((state.retryAt ?: 0) - now + 999) / 1_000
    RcField("Chess.com username", error = state.error) {
        RcTextField(
            name, "Chess.com username", Modifier.testTag("chesscom-username"), kind = RcInputKind.Username, imeAction = ImeAction.Search,
            error = state.error, onSubmit = onLookUp,
        )
    }
    if (left > 0) RcText("Too many searches. Try again in ${Words.clock(left)}.", RcTextRole.Ui, color = RcTheme.colors.warn)
    RcButton(
        "Look Up", onLookUp, Modifier.fillMaxWidth().testTag("chesscom-lookup"), enabled = name.text.isNotBlank() && left <= 0,
        loading = state.isLookingUp, loadingLabel = "Looking…",
    )
}

/** "Is this you?" */
@Composable
private fun Found(found: AccountLookup, isLinking: Boolean, onLink: () -> Unit, onNotMe: () -> Unit) = Column(
    Modifier.fillMaxWidth().border(RcStroke.hairline, RcTheme.colors.borderStrong).padding(RcSpacing.s12),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
) {
    val name = found.profile.shownName
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
        RcAvatarView(name, Modifier.clearAndSetSemantics {}, RcSize.touchTarget)
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(name, RcTextRole.Button, color = RcTheme.colors.text)
            val games = if (found.totalRatedGames == 0) "No rated games yet" else Words.count(found.totalRatedGames, "rated game")
            RcText(listOfNotNull(ConnectedCard.ratings(found.ratings), games).joinToString(" · "), RcTextRole.Axis, color = RcTheme.colors.textSoft)
        }
    }
    RcButtonPair(
        first = { RcButton("Link This Account", onLink, it.testTag("chesscom-link"), loading = isLinking, loadingLabel = "Linking…") },
        second = { RcButton("Not Me", onNotMe, it, RcButtonVariant.Secondary, enabled = !isLinking) },
    )
}

@Composable
private fun LichessForm(state: LichessState, onConnect: () -> Unit) {
    Hint("Sign in on Lichess and approve read-only access to your games. You come straight back here.")
    if (state.error != null) RcBanner(state.error, tone = RcBannerTone.Warn)
    RcButton(
        "Connect Lichess", onConnect, Modifier.fillMaxWidth().testTag("lichess-connect"), RcButtonVariant.Secondary,
        icon = RcIcon.ExternalLink, loading = state.isWaiting, loadingLabel = "Waiting for Lichess…",
    )
}

@Composable
private fun Disconnect(provider: AccountProvider, imported: Int, busy: Boolean, onCancel: () -> Unit, onConfirm: (deleteGames: Boolean) -> Unit) {
    var deleteGames by rememberSaveable { mutableStateOf(false) }
    PartTitle("Disconnect ${provider.title}?", role = RcTextRole.SectionSerif)
    RcText(
        "New games stop importing. Games already imported stay in your archive unless you remove them.",
        RcTextRole.Body, color = RcTheme.colors.textSoft,
    )
    if (imported > 0) {
        RcCheckbox(
            if (imported == 1) "Also delete the 1 imported game and its review"
            else "Also delete the ${Words.number(imported)} imported games and their reviews",
            deleteGames, { deleteGames = it }, Modifier.testTag("delete-games"), enabled = !busy,
        )
    }
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
        RcButton(
            "Disconnect", { onConfirm(deleteGames) }, Modifier.fillMaxWidth().testTag("disconnect-confirm"), RcButtonVariant.Danger,
            loading = busy, loadingLabel = "Disconnecting…",
        )
        RcButton("Keep It", onCancel, Modifier.fillMaxWidth(), RcButtonVariant.Secondary, enabled = !busy)
    }
}
