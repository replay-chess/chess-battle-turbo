package tech.playchess.replaychess.feature.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.MemberGate
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcMemberGate
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The first tab. A member sees what to do next; anybody else the membership card and what is open to them (ruling R12). */
@Composable
internal fun HomeScreen() {
    val session by LocalAppServices.current.session.state.collectAsStateWithLifecycle()
    val me = session.me ?: return
    if (me.entitlement.member) MemberHome() else VisitorHome(me.user.name, me.entitlement.paywallReason)
}

/** How Home is laid out (07 section 3.1). */
private class HomeLayout(
    /** Two columns: a tablet, an unfolded phone. */
    val isWide: Boolean,
    /** A small phone shows less. */
    val isShort: Boolean,
) {
    val gap: Dp get() = if (isShort) RcSpacing.s8 else RcSpacing.cardGap
}

private val WideFrom = 700.dp
private val ShortTo = 700.dp
private val ColumnWidth = 620.dp
private val WideWidth = 1120.dp

@Composable
internal fun MemberHome(model: HomeViewModel = hiltViewModel()) {
    val state by model.home.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val online by LocalAppServices.current.system.online.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    FollowLoad(model.home)

    // A session needs the server: offline the button says so and does not open an empty runner.
    val start: (SessionStart) -> Unit = { start ->
        if (online) navigator.push(AppRoute.TrainSession(start)) else overlays.toast(RcToast("Needs a connection", RcToastKind.Warning))
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= WideFrom
        val layout = HomeLayout(isWide = wide, isShort = !wide && window <= ShortTo)
        RcPullToRefresh(model::refresh, Modifier.fillMaxSize()) {
            Page(if (wide) WideWidth else ColumnWidth, layout.gap) {
                val home = state.value
                val reason = state.error?.paywallReason
                val failure = LoadFailure.of(state, "your home page")
                when {
                    reason != null -> GateCard(reason)
                    home != null && wide -> WideHome(home, online && !state.isOffline, layout, model, start)
                    home != null -> NarrowHome(home, online && !state.isOffline, layout, model, start)
                    failure != null -> RcLoadFailure(
                        failure.title,
                        failure.message,
                        isOffline = failure.isOffline,
                        waitSeconds = failure.waitSeconds,
                        loading = state.isLoading,
                    ) { scope.launch { model.home.load(fresh = true) } }
                    else -> HomeSkeleton(wide)
                }
            }
        }
    }
}

/** The scrolling column in the middle of the window. */
@Composable
private fun Page(maxWidth: Dp, gap: Dp, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag("home"),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    Column(
        Modifier
            .widthIn(max = maxWidth)
            .fillMaxWidth()
            .padding(start = RcSpacing.screenMargin, end = RcSpacing.screenMargin, top = RcSpacing.s8, bottom = RcSpacing.s16),
        verticalArrangement = Arrangement.spacedBy(gap),
        content = content,
    )
}

@Composable
private fun NarrowHome(home: HomeData, online: Boolean, layout: HomeLayout, model: HomeViewModel, start: (SessionStart) -> Unit) {
    HomeHeader(home, online)
    home.import?.let { ImportCard(it) }
    NextCard(home, layout.isWide, showsNote = !layout.isShort, model)
    BankCard(home, model, start)
    WeekCard(home, showsNote = !layout.isShort)
    if (!layout.isShort) PlayCard()
    RecentCard(home.recent)
}

@Composable
private fun WideHome(home: HomeData, online: Boolean, layout: HomeLayout, model: HomeViewModel, start: (SessionStart) -> Unit) {
    val navigator = LocalNavigator.current
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalAlignment = Alignment.CenterVertically) {
        HomeHeader(home, online, Modifier.weight(1f))
        RcButton("New Game", { navigator.push(AppRoute.Play()) }, icon = RcIcon.PlayMoves)
    }
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            home.import?.let { ImportCard(it) }
            NextCard(home, layout.isWide, showsNote = true, model)
            BankCard(home, model, start)
            WeekCard(home, showsNote = true)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            PlayCard()
            RecentCard(home.recent)
        }
    }
}

@Composable
private fun NextCard(home: HomeData, isWide: Boolean, showsNote: Boolean, model: HomeViewModel) {
    val next = home.`continue`
    val start = home.startHere
    if (next != null) {
        ContinueCard(next, isWide, showsNote, model)
    } else if (start != null) {
        StartHereCard(start, offersImport = !home.hasLinkedAccount, isWide, model)
    }
}

/** A person without a membership: the card, and the parts of the app that are open to them. */
@Composable
private fun VisitorHome(name: String, reason: PaywallReason) {
    val navigator = LocalNavigator.current
    Page(ColumnWidth, RcSpacing.cardGap) {
        RcText(
            "Welcome, $name.",
            RcTextRole.SectionSerif,
            Modifier.padding(bottom = RcSpacing.s4).semantics { heading() },
            color = RcTheme.colors.text,
        )
        GateCard(reason)
        RcCard(padding = 0.dp) {
            RcCardHeader("Open to you")
            RcHubRow(
                "Play a Bot",
                { navigator.push(AppRoute.Play(PlaySetup(tab = PlayTab.Bot, source = "home"))) },
                subtitle = "On this phone, at your level",
                icon = RcIcon.TabPlay,
            )
            RcHubRow(
                "Legends",
                { navigator.push(AppRoute.Learn(LearnSection.Legends())) },
                subtitle = "Their games, positions and first lessons",
                icon = RcIcon.SettingsPieces,
            )
            RcHubRow(
                "Openings",
                { navigator.push(AppRoute.Learn(LearnSection.Openings())) },
                subtitle = "Every line, move by move",
                icon = RcIcon.OpeningLines,
            )
            RcHubRow(
                "Tournaments",
                { navigator.push(AppRoute.Tournaments()) },
                subtitle = "See what is on",
                icon = RcIcon.Tournaments,
                last = true,
            )
        }
    }
}

/** The membership card in place of a member's screen. */
@Composable
private fun GateCard(reason: PaywallReason) {
    val navigator = LocalNavigator.current
    val gate = MemberGate.of(
        reason,
        offer = "The coach reviews every game you play, turns your mistakes into puzzles and plans your training.",
        keep = "training",
    )
    val isNew = reason == PaywallReason.Required || reason == PaywallReason.TrialAvailable
    RcMemberGate(
        gate.title,
        gate.message,
        gate.button,
        { navigator.showPaywall(reason) },
        features = if (isNew) GateFeatures else emptyList(),
    )
}

private val GateFeatures = listOf("A review of every game", "A Mistake Bank from your own games", "A Weakness Profile and drills")
