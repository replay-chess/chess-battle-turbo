package tech.playchess.replaychess.feature.profile.page

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.RatingPool
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcMenu
import tech.playchess.replaychess.core.designsystem.component.RcMenuItem
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.ui.isLargeText
import tech.playchess.replaychess.feature.profile.ui.onPage

/** The own profile and the page of another player. */
@Composable
internal fun ProfileScreen(who: Who, tab: ProfileTab? = null, pool: RatingPool? = null) {
    val model = hiltViewModel<ProfileViewModel, ProfileViewModel.Factory> { factory ->
        factory.create(who, pool?.let { wanted -> TimeClass.entries.first { it.key == wanted.key } })
    }
    val state by model.state.collectAsStateWithLifecycle()
    val online by model.online.collectAsStateWithLifecycle()
    var open by rememberSaveable { mutableStateOf(tab ?: ProfileTab.Overview) }
    val overlays = LocalRcOverlays.current
    val context = LocalContext.current

    LifecycleEventEffect(Lifecycle.Event.ON_START) { model.onShown() }
    LaunchedEffect(open) { model.open(open) }

    fun block(blocked: Boolean) {
        model.block(blocked) { worked -> overlays.sayBlocked(state.name, blocked, worked) { block(false) } }
    }

    RcTopBarContent(title = if (who == Who.Me) "Profile" else "Player") {
        if (state.profile != null) {
            ProfileMenu(
                state,
                onShare = { model.link?.let(context::share) },
                onBlock = {
                    overlays.dialog(
                        RcDialog(
                            title = "Block ${state.name}?",
                            text = "They can’t challenge you and you won’t be paired with them. They aren’t told.",
                            confirmLabel = "Block",
                            onConfirm = { block(true) },
                        ),
                    )
                },
                onUnblock = { block(false) },
            )
        }
    }
    ProfileContent(
        state, open, online,
        onTab = { open = it },
        actions = remember(model) {
            ProfileActions(
                retry = model::retry,
                refresh = model::refresh,
                openTab = model::open,
                choosePool = model::choosePool,
                list = model::list,
                moreGames = model::moreGames,
                unblock = { block(false) },
            )
        },
    )
}

private fun RcOverlays.sayBlocked(name: String, blocked: Boolean, worked: Boolean, undo: () -> Unit) = toast(
    when {
        !worked -> RcToast("Couldn’t update the block. Try again.", RcToastKind.Error)
        blocked -> RcToast("$name blocked. They can’t challenge you or be paired with you.", RcToastKind.Undo, "Undo", undo)
        else -> RcToast("$name unblocked.", RcToastKind.Success)
    },
)

private fun Context.share(link: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
    startActivity(Intent.createChooser(send, null))
}

/** What the page can ask for. Where a tap leads goes through [LocalNavigator]. */
internal class ProfileActions(
    val retry: () -> Unit = {},
    val refresh: suspend () -> Unit = {},
    val openTab: (ProfileTab) -> Unit = {},
    val choosePool: (TimeClass) -> Unit = {},
    val list: (Outcome) -> Unit = {},
    val moreGames: () -> Unit = {},
    val unblock: () -> Unit = {},
)

@Composable
private fun ProfileMenu(state: ProfileState, onShare: () -> Unit, onBlock: () -> Unit, onUnblock: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val navigator = LocalNavigator.current
    Box {
        RcIconButton(RcIcon.More, "More", Modifier.testTag("profile-more")) { open = true }
        RcMenu(open, { open = false }, menuItems(state, navigator, onShare, onBlock, onUnblock), alignEnd = true)
    }
}

internal fun menuItems(state: ProfileState, navigator: Navigator, onShare: () -> Unit, onBlock: () -> Unit, onUnblock: () -> Unit): List<RcMenuItem> {
    val player = state.profile?.player ?: return emptyList()
    val name = state.name
    return buildList {
        add(RcMenuItem("Share Profile Link", RcIcon.Share, onClick = onShare))
        if (state.isOwn) {
            add(RcMenuItem("See It as Others Do", RcIcon.ShowSolution) { navigator.push(AppRoute.Player(player.username)) })
            add(RcMenuItem("Settings", RcIcon.Settings, startsGroup = true) { navigator.push(AppRoute.Settings) })
            add(RcMenuItem("Membership", RcIcon.SettingsMembership) { navigator.push(AppRoute.SettingsDetail(SettingsSection.Membership)) })
        } else if (!state.isSelf) {
            add(
                RcMenuItem("Report $name", RcIcon.Report, startsGroup = true) {
                    navigator.present(AppRoute.Report(ReportTarget.Player(player.ref, name, player.username)))
                },
            )
            when {
                !state.signedIn || state.blocking -> Unit
                state.isBlocked -> add(RcMenuItem("Unblock $name", RcIcon.Security, onClick = onUnblock))
                else -> add(RcMenuItem("Block $name", RcIcon.Security, destructive = true, onClick = onBlock))
            }
        }
    }
}

/** The page without its view model, for tests and previews. */
@Composable
internal fun ProfileContent(
    state: ProfileState,
    tab: ProfileTab,
    online: PlayerPresence?,
    onTab: (ProfileTab) -> Unit,
    actions: ProfileActions,
) {
    val list = rememberLazyListState()
    // The tabs stay where they are; what is below them starts at its top.
    LaunchedEffect(tab) { if (list.firstVisibleItemIndex >= TABS_AT) list.scrollToItem(TABS_AT) }
    val isLimited = state.isLimited
    RcPullToRefresh(actions.refresh, Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
        LazyColumn(Modifier.fillMaxSize().testTag("profile"), list, contentPadding = PaddingValues(bottom = RcSpacing.s32)) {
            when (val page = state.page) {
                Page.Loading -> item("loading") { ProfileSkeleton(Modifier.onPage().padding(top = RcSpacing.s8)) }
                is Page.Failed -> item("failed") {
                    val failure = LoadFailure.of(page.error, if (state.isOwn) "your profile" else "this profile", page.failures)
                    RcLoadFailure(
                        failure.title, failure.message, Modifier.padding(top = RcSpacing.s32),
                        failure.isOffline, failure.waitSeconds, onRetry = actions.retry,
                    )
                }
                Page.Missing -> item("missing") { if (state.isOwn) NoUsername() else PlayerNotFound(state.who, state.signedIn) }
                is Page.Loaded -> {
                    item("header") { ProfileHeader(state, page.profile, online, actions.unblock, Modifier.onPage()) }
                    if (isLimited) {
                        item("private") { PrivateProfile(state.name, Modifier.onPage()) }
                    } else {
                        stickyHeader("tabs") { ProfileTabs(tab, onTab) }
                        panel(tab, state, page, onTab, actions)
                    }
                }
            }
        }
    }
}

private const val TABS_AT = 1

private fun LazyListScope.panel(tab: ProfileTab, state: ProfileState, page: Page.Loaded, onTab: (ProfileTab) -> Unit, actions: ProfileActions) =
    when (tab) {
        ProfileTab.Overview -> overview(state, page.profile, onTab, actions)
        ProfileTab.Games -> games(state, actions)
        ProfileTab.Stats -> stats(state, actions)
        ProfileTab.Milestones -> milestones(state, actions)
    }

/** Four equal tabs with a line under the open one. They stay at the top while the page scrolls. */
@Composable
internal fun ProfileTabs(selected: ProfileTab, onSelect: (ProfileTab) -> Unit) {
    val colors = RcTheme.colors
    if (isLargeText) {
        RcTabs(
            ProfileTab.entries.map { RcOption(it, it.title) }, selected, onSelect,
            Modifier.background(colors.bg).testTag("profile-tabs"),
        )
        return
    }
    Box(Modifier.fillMaxWidth().background(colors.bg)) {
        Row(Modifier.onPage().rcEdges(colors.border, bottom = true).selectableGroup().testTag("profile-tabs")) {
            ProfileTab.entries.forEach { tab ->
                val on = tab == selected
                Box(
                    Modifier
                        .weight(1f)
                        .testTag("profile-tab-${tab.key}")
                        .heightIn(min = RcSize.touchTarget)
                        .then(if (on) Modifier.rcEdges(colors.accent, bottom = true, width = RcStroke.rule) else Modifier)
                        .selectable(on, role = Role.Tab) { onSelect(tab) },
                    contentAlignment = Alignment.Center,
                ) {
                    RcText(
                        tab.title,
                        if (on) RcTextRole.UiStrong else RcTextRole.Ui,
                        color = if (on) colors.text else colors.textSoft,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

internal val ProfileTab.title: String get() = name

/** The account exists and has no name in links yet. */
@Composable
private fun NoUsername() {
    val navigator = LocalNavigator.current
    RcEmptyState(
        "Pick Your Profile Link First",
        "Choose a username, then your profile opens here and friends can find you.",
        Modifier.padding(top = RcSpacing.s32),
        icon = RcIcon.TabProfile,
        action = RcAction("Choose a Username") { navigator.push(AppRoute.SettingsDetail(SettingsSection.Account)) },
    )
}
