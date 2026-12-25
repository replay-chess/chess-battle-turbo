package tech.playchess.replaychess.feature.tournaments.arena

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.drop
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.InviteState
import tech.playchess.replaychess.core.data.model.Participant
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.PersonAvatar
import tech.playchess.replaychess.feature.tournaments.support.TWO_COLUMNS_FROM
import tech.playchess.replaychess.feature.tournaments.support.WideButton
import tech.playchess.replaychess.feature.tournaments.support.WordsAnd
import tech.playchess.replaychess.feature.tournaments.support.boxed
import tech.playchess.replaychess.feature.tournaments.support.isLargeText
import tech.playchess.replaychess.feature.tournaments.support.joinStateAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis

/** Before the start: how long, where, who. */
@Composable
internal fun Lobby(state: ArenaState, model: ArenaModel) {
    val search = rememberTextFieldState()
    LaunchedEffect(search, model) { snapshotFlow { search.text.toString() }.drop(1).collect(model::search) }
    Column(Modifier.fillMaxSize().background(RcTheme.colors.bg).testTag("lobby")) {
        RcPullToRefresh(model::load, Modifier.weight(1f).fillMaxWidth()) {
            BoxWithConstraints(Modifier.fillMaxSize(), Alignment.TopCenter) {
                if (maxWidth >= TWO_COLUMNS_FROM) {
                    Row(Modifier.widthIn(max = 1080.dp).padding(horizontal = RcSpacing.s16), Arrangement.spacedBy(RcSpacing.s16)) {
                        Column(
                            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = RcSpacing.s16),
                            Arrangement.spacedBy(RcSpacing.s12),
                        ) {
                            StartCard(state)
                            FactsCard(state, model)
                        }
                        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(vertical = RcSpacing.s16)) { players(state, model, search) }
                    }
                } else {
                    LazyColumn(
                        Modifier.widthIn(max = 640.dp).fillMaxSize(),
                        contentPadding = PaddingValues(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
                    ) {
                        item("start") { Box(Modifier.padding(bottom = RcSpacing.s12)) { StartCard(state) } }
                        item("facts") { Box(Modifier.padding(bottom = RcSpacing.s12)) { FactsCard(state, model) } }
                        players(state, model, search)
                    }
                }
            }
        }
        LobbyBar(state, model)
    }
}

/** The large clock. */
@Composable
private fun StartCard(state: ArenaState) {
    val card = state.card ?: return
    val colors = RcTheme.colors
    val title = if (state.untilStart > 0) "Starts in" else "Starting now"
    val spoken = if (state.untilStart > 0) "$title, ${ArenaCopy.spoken(state.untilStart)}" else title
    RcCard(gap = RcSpacing.s12) {
        Column(Modifier.clearAndSetSemantics { contentDescription = spoken }, Arrangement.spacedBy(RcSpacing.s4)) {
            RcOverline(title, heading = false)
            RcText(ArenaCopy.countdown(state.untilStart), RcTextRole.StatNumber, color = colors.text, maxLines = 1)
            RcText(ArenaCopy.start(card.startsMillis, state.now), RcTextRole.Ui, color = colors.textSoft)
        }
        RcProgressBar(state.lobbyShare, "Time until the start")
        val delayed = state.live.delayedTo
        when {
            delayed != null ->
                RcBanner("Not enough players yet. We moved the start to ${ArenaCopy.time(delayed)}.", tone = RcBannerTone.Warn)
            state.me?.isHost == true -> RcBanner("You are hosting. Start now to begin early, or let the clock run.")
        }
    }
}

private val BOARD = 96.dp

@Composable
private fun FactsCard(state: ArenaState, model: ArenaModel) {
    val card = state.card ?: return
    val first = state.snapshot?.tournament?.positions?.firstOrNull() ?: card.source
    val colors = RcTheme.colors
    RcCard(gap = RcSpacing.s12) {
        val words = @Composable { modifier: Modifier ->
            Column(modifier, Arrangement.spacedBy(RcSpacing.s4)) {
                RcOverline(if (card.positionsCount > 1) "First of ${card.positionsCount} positions" else "The position", heading = false)
                RcText(first.label, RcTextRole.ButtonAuth, color = colors.text)
                RcText(listOfNotNull(first.note, ArenaCopy.STUDY_LINE).joinToString(" "), RcTextRole.Ui, color = colors.textSoft)
            }
        }
        if (isLargeText()) {
            RcMiniBoard(first.fen, ArenaCopy.board(first), size = BOARD)
            words(Modifier.fillMaxWidth())
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcMiniBoard(first.fen, ArenaCopy.board(first), size = BOARD)
                words(Modifier.weight(1f))
            }
        }
        RcDivider()
        ArenaFacts(state)
        if (state.inviteUrl != null) {
            RcButton(
                "Invite Players",
                model::share,
                Modifier.fillMaxWidth().testTag("lobby-share"),
                RcButtonVariant.Secondary,
                icon = RcIcon.Share,
            )
        }
    }
}

/** From this many players on one can look for a name. */
private const val SEARCH_FROM = 16

private fun LazyListScope.players(state: ArenaState, model: ArenaModel, search: TextFieldState) {
    val card = state.card ?: return
    item("players-head") {
        Column(Modifier.boxed(isFirst = true)) {
            Box(Modifier.fillMaxWidth().padding(RcSpacing.cardPaddingCompact)) {
                RcOverline(ArenaCopy.playersHeading(card.players, card.cap))
            }
            if (card.players >= SEARCH_FROM) {
                RcSearchField(
                    search,
                    "Find a player",
                    Modifier.padding(horizontal = RcSpacing.cardPaddingCompact).padding(bottom = RcSpacing.s12),
                )
            }
            RcDivider()
        }
    }
    when {
        state.participants == null && state.playersFailed -> item("players-failed") {
            Box(Modifier.fillMaxWidth().boxed(isLast = true).padding(RcSpacing.cardPaddingCompact)) {
                RcBanner(
                    "The players didn’t load.",
                    tone = RcBannerTone.Warn,
                    actionLabel = "Try Again",
                    onAction = model::retryPlayers,
                )
            }
        }
        state.participants == null -> item("players-skeleton") {
            RcSkeletonRegion(Modifier.boxed(isLast = true).padding(horizontal = RcSpacing.cardPaddingCompact)) {
                Column { repeat(5) { RcSkeletonRow() } }
            }
        }
        state.players.isEmpty() -> item("players-none") {
            Box(Modifier.fillMaxWidth().boxed(isLast = true).padding(RcSpacing.cardPadding)) {
                RcText(
                    if (state.found == null) "Nobody has joined yet. Invite a friend to be the first." else "No player with this name.",
                    RcTextRole.ButtonSecondary,
                    color = RcTheme.colors.textSoft,
                )
            }
        }
        else -> {
            items(state.players, key = { "player-${it.player.ref ?: it.seed}" }) { player ->
                PlayerRow(state, player, isLast = !state.hasMorePlayers && player === state.players.last()) { model.openPlayer(player.player) }
            }
            if (state.hasMorePlayers) {
                item("players-more") { Box(Modifier.fillMaxWidth().boxed(isLast = true), Alignment.Center) { MoreButton(state, model) } }
            }
        }
    }
}

@Composable
internal fun MoreButton(state: ArenaState, model: ArenaModel) = RcButton(
    "Show More",
    model::loadMore,
    Modifier.padding(RcSpacing.s8),
    RcButtonVariant.Text,
    loading = ArenaTask.LoadingMore in state.running,
    loadingLabel = "Loading…",
)

@Composable
private fun PlayerRow(state: ArenaState, row: Participant, isLast: Boolean, onOpen: () -> Unit) {
    val colors = RcTheme.colors
    val player = row.player
    val isMe = state.isMe(player)
    val large = isLargeText()
    Row(
        Modifier
            .fillMaxWidth()
            .boxed(isLast = isLast)
            .background(if (isMe) colors.fill else colors.surface)
            .rcEdges(colors.border, left = true, right = true)
            .rcEdges(if (isLast) colors.border else colors.borderSubtle, bottom = true)
            .heightIn(min = RcSize.rowSettings)
            .clickable(enabled = player.username != null, onClickLabel = "open the profile", role = Role.Button, onClick = onOpen)
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s4),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        PersonAvatar(player)
        FlowRow(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(
                if (isMe) "${player.displayName} (you)" else player.displayName,
                if (isMe) RcTextRole.Button else RcTextRole.ButtonSecondary,
                Modifier.alignByBaseline(),
                color = colors.text,
                maxLines = if (large) 2 else 1,
            )
            player.rating?.let { RcText("$it", RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft) }
        }
        when {
            state.justJoined(player) -> RcText("Just joined", RcTextRole.Tag, color = colors.good)
            "host" in row.tags -> RcText("Host", RcTextRole.Tag, color = colors.textSoft)
        }
    }
}

/** Join, or your place and the way out; for the host the start. */
@Composable
private fun LobbyBar(state: ArenaState, model: ArenaModel) = RcBottomActions(insets = false) {
    val overlays = LocalRcOverlays.current
    val me = state.me
    if (me?.isHost == true) {
        WideButton(
            "Start Now",
            model::start,
            Modifier.testTag("lobby-start"),
            icon = RcIcon.TabPlay,
            loading = ArenaTask.Starting in state.running,
            loadingLabel = "Starting…",
        )
    }
    if (me?.participant != true) return@RcBottomActions JoinArena(state, model, "Join Tournament", "lobby-join")
    val seed = @Composable { modifier: Modifier ->
        // The answer to "Join Tournament" for TalkBack too: a toast would cover the button beside it.
        val spoken = Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("lobby-seed")
        RcText(ArenaCopy.seed(me.seed, me.of), RcTextRole.ButtonSecondary, modifier.then(spoken), color = RcTheme.colors.textSoft)
    }
    if (!me.canLeave) return@RcBottomActions seed(Modifier.fillMaxWidth().padding(vertical = RcSpacing.s8))
    WordsAnd(
        end = {
            RcButton(
                "Leave",
                { overlays.askToLeave(model) },
                Modifier.testTag("lobby-leave").then(if (isLargeText()) Modifier.fillMaxWidth() else Modifier),
                RcButtonVariant.DangerOutline,
                loading = ArenaTask.Leaving in state.running,
                loadingLabel = "Leaving…",
            )
        },
        words = seed,
    )
}

/** The way into the arena, also for somebody who has to sign in or become a member first. */
@Composable
internal fun JoinArena(state: ArenaState, model: ArenaModel, title: String, tag: String) {
    val soft = RcTheme.colors.textSoft
    if (state.card?.joinStateAt(state.now) == InviteState.Full) {
        RcText("Tournament full. ${ArenaCopy.full(state.card.cap)}", RcTextRole.ButtonSecondary, color = soft, textAlign = TextAlign.Center)
        return
    }
    WideButton(
        state.gate?.title ?: title,
        model::join,
        Modifier.testTag(tag),
        loading = ArenaTask.Joining in state.running,
        loadingLabel = "Joining…",
    )
    state.gate?.note?.let { RcText(it, RcTextRole.Caption, color = soft, textAlign = TextAlign.Center) }
}
