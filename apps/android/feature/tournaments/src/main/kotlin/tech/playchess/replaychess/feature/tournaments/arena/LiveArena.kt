package tech.playchess.replaychess.feature.tournaments.arena

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.clock.Clocks
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.Standings
import tech.playchess.replaychess.core.data.model.TopBoard
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.feature.tournaments.support.Announcement
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.LiveMark
import tech.playchess.replaychess.feature.tournaments.support.PersonAvatar
import tech.playchess.replaychess.feature.tournaments.support.StandingRowView
import tech.playchess.replaychess.feature.tournaments.support.StandingsHead
import tech.playchess.replaychess.feature.tournaments.support.TWO_COLUMNS_FROM
import tech.playchess.replaychess.feature.tournaments.support.WideButton
import tech.playchess.replaychess.feature.tournaments.support.WordsAnd
import tech.playchess.replaychess.feature.tournaments.support.isLargeText
import tech.playchess.replaychess.feature.tournaments.support.key
import tech.playchess.replaychess.feature.tournaments.support.lateEntryMillis
import tech.playchess.replaychess.feature.tournaments.support.rememberPicture

/** The running arena: who leads, the best game, and the next opponent, always at hand at the bottom. */
@Composable
internal fun LiveArena(state: ArenaState, model: ArenaModel) {
    val colors = RcTheme.colors
    val awake = if (state.pairing.state == PairingState.Searching) Modifier.keepScreenOn() else Modifier
    BoxWithConstraints(awake.fillMaxSize().background(colors.bg).testTag("arena-live"), Alignment.TopCenter) {
        val width = maxWidth
        // Very large text: the card scrolls, so that the standings keep their place.
        val card = Modifier.heightIn(max = maxHeight * 0.6f).verticalScroll(rememberScrollState())
        if (width >= TWO_COLUMNS_FROM) {
            Row(Modifier.widthIn(max = 1240.dp).fillMaxSize().padding(RcSpacing.s16), Arrangement.spacedBy(RcSpacing.s16)) {
                Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s12)) {
                    ConnectionLine(state, model)
                    StandingsPanel(state, model, Modifier.weight(1f, fill = false))
                }
                Column(Modifier.width((width * 0.42f).coerceIn(340.dp, 520.dp)), Arrangement.spacedBy(RcSpacing.s12)) {
                    TopBoardPlace(state, model, Modifier.weight(1f, fill = false))
                    PairingCard(
                        state,
                        model,
                        Modifier.background(colors.surface).border(RcStroke.hairline, colors.border).then(card).padding(RcSpacing.cardPadding),
                    )
                }
            }
        } else {
            Column(Modifier.widthIn(max = 640.dp).fillMaxSize()) {
                Column(
                    Modifier.weight(1f).padding(horizontal = RcSpacing.screenMargin).padding(top = RcSpacing.s12),
                    Arrangement.spacedBy(RcSpacing.s12),
                ) {
                    RcSegmented(
                        listOf(RcOption(ArenaView.Standings, "Standings"), RcOption(ArenaView.Board, "Top Board")),
                        state.view,
                        model::choose,
                        "What to show",
                    )
                    ConnectionLine(state, model)
                    if (state.view == ArenaView.Standings) {
                        StandingsPanel(state, model, Modifier.weight(1f, fill = false).padding(bottom = RcSpacing.s12))
                    } else {
                        TopBoardPlace(state, model, Modifier.weight(1f))
                    }
                }
                PairingCard(
                    state,
                    model,
                    Modifier
                        .background(colors.surface)
                        .rcEdges(colors.border, top = true)
                        .then(card)
                        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.cardPaddingCompact),
                )
            }
        }
    }
}

/** "Reconnecting to the arena", only while it does. */
@Composable
private fun ConnectionLine(state: ArenaState, model: ArenaModel) {
    val warn = RcTheme.colors.warn
    if (state.isReconnecting) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RcSpinner(color = warn)
            RcText("Reconnecting to the arena", RcTextRole.Ui, color = warn)
        }
        Announcement("Reconnecting to the arena")
    } else if (state.standings != null && state.standingsFailed) {
        WordsAnd(end = { RcButton("Try Again", model::retryStandings, variant = RcButtonVariant.Text) }) { modifier ->
            RcText("Couldn’t refresh the standings", RcTextRole.Ui, modifier, color = warn)
        }
    }
}

// Standings

@Composable
private fun StandingsPanel(state: ArenaState, model: ArenaModel, modifier: Modifier) {
    val colors = RcTheme.colors
    Column(modifier.background(colors.surface).border(RcStroke.hairline, colors.border)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = RcSize.buttonSmall).padding(horizontal = RcSpacing.cardPaddingCompact),
            Arrangement.spacedBy(RcSpacing.s8),
            Alignment.CenterVertically,
        ) {
            RcOverline(ArenaCopy.standingsHeading(state.card?.players ?: 0, isFinal = false), Modifier.weight(1f))
            LiveMark(!state.isReconnecting)
        }
        RcDivider()
        when {
            state.standings != null -> StandingsList(state.standings, state, model)
            state.standingsFailed -> RcErrorState(
                "The Standings Didn’t Load",
                "Check your connection and try again.",
                action = RcAction("Try Again", onClick = model::retryStandings),
            )
            else -> RcSkeletonRegion(Modifier.padding(horizontal = RcSpacing.cardPaddingCompact)) {
                Column { repeat(6) { RcSkeletonRow() } }
            }
        }
    }
}

@Composable
private fun StandingsList(standings: Standings, state: ArenaState, model: ArenaModel) {
    val list = rememberLazyListState()
    val mine = state.myRow
    val mineKey = state.myKey
    // The person's own row stands below the list while the list does not show it.
    val showsMine by remember(mineKey, list) {
        derivedStateOf {
            val layout = list.layoutInfo
            layout.visibleItemsInfo.any { it.key == mineKey && it.offset + it.size / 2 in 0..layout.viewportEndOffset }
        }
    }
    Column {
        StandingsHead()
        RcPullToRefresh(model::loadStandings, Modifier.weight(1f, fill = false)) {
            LazyColumn(Modifier.fillMaxWidth(), list) {
                if (standings.rows.isEmpty()) {
                    item("none") {
                        RcText(
                            "No results yet. The first games are being played.",
                            RcTextRole.ButtonSecondary,
                            Modifier.padding(RcSpacing.cardPadding),
                            color = RcTheme.colors.textSoft,
                        )
                    }
                }
                items(standings.rows, key = { it.key }) { row -> StandingRowView(row, state.isMe(row.player), model::openPlayer, Modifier.animateItem()) }
                if (state.hasMoreStandings) item("more") { Box(Modifier.fillMaxWidth(), Alignment.Center) { MoreButton(state, model) } }
            }
        }
        if (mine != null && !showsMine) {
            RcDivider(color = RcTheme.colors.borderStrong)
            StandingRowView(mine, isMe = true, model::openPlayer, Modifier.testTag("standings-mine"))
        }
    }
}

// Top board

private val BOARD_MAX = 520.dp
private val BOARD_MIN = 200.dp

/** Room for a name, a place and a clock when the board is smaller. */
private val BAR_MIN = 340.dp

/** Gives the board the size that fits with its two bars and its button, so that both clocks can be seen without scrolling. */
@Composable
private fun TopBoardPlace(state: ArenaState, model: ArenaModel, modifier: Modifier) = BoxWithConstraints(modifier.fillMaxWidth()) {
    val others = RcSize.playerBarCompact * 2 + RcSize.button + RcSpacing.s12 * 3
    val side = min(min(maxWidth, maxHeight - others), BOARD_MAX).coerceAtLeast(BOARD_MIN)
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = RcSpacing.s12),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterHorizontally,
    ) {
        val top = state.topBoard
        if (top == null) {
            RcEmptyCard(
                "No Games in Play Right Now",
                "The top board shows the game of the highest-ranked player.",
                icon = RcIcon.Spectate,
            )
        } else {
            TopBoardPanel(top, side, model)
        }
    }
}

@Composable
private fun TopBoardPanel(top: TopBoard, side: Dp, model: ArenaModel) {
    Column(Modifier.width(maxOf(side, BAR_MIN)), horizontalAlignment = Alignment.CenterHorizontally) {
        TopBar(top, Side.BLACK, BoardEdge.Bottom, model)
        RcBoardPicture(
            BoardModel(top.fen, lastMove = top.lastMove?.let { UciMove.parse(it.from + it.to) }),
            "Top board, ${top.white.displayName} against ${top.black.displayName}, move ${top.moveNo}",
            Modifier.size(side),
        )
        TopBar(top, Side.WHITE, BoardEdge.Top, model)
    }
    val watch = @Composable { modifier: Modifier ->
        RcButton(
            "Watch This Game",
            { model.watch(top.gameRef) },
            modifier.testTag("top-board-watch"),
            RcButtonVariant.Secondary,
            icon = RcIcon.Spectate,
        )
    }
    WordsAnd(end = { watch(if (isLargeText()) Modifier.fillMaxWidth() else Modifier) }) { modifier ->
        RcOverline("Top board · move ${top.moveNo}", modifier, heading = false)
    }
}

private val GameClocks.wire: Clocks get() = Clocks(w, b, run, at)

@Composable
private fun TopBar(top: TopBoard, side: Side, edge: BoardEdge, model: ArenaModel) {
    val player = if (side == Side.WHITE) top.white else top.black
    val place = listOfNotNull(player.rank?.let { ArenaCopy.ordinal(it) }, "${player.score} pts").joinToString(" · ")
    val clock = remember(top.gameRef, top.clocks, side) {
        top.clocks?.let { clocks ->
            if (clocks.run == side) RcClockFace.running(clocks.wire, side, model.serverNow()) else RcClockFace.Waiting(clocks.wire[side])
        }
    }
    RcPlayerBar(
        RcPlayer(
            player.displayName,
            player.rating?.toString(),
            picture = rememberPicture(player.avatarUrl),
            seed = player.ref ?: player.displayName,
        ),
        edge,
        note = RcPlayerNote(if (player.fire) "$place · 2× next" else place),
        isToMove = top.clocks?.run == side,
        clock = clock,
        compact = true,
    )
}

// Pairing

private val PairingView.tag: String
    get() = when (this) {
        PairingView.Idle -> "pairing-idle"
        PairingView.Searching -> "pairing-searching"
        PairingView.Matched -> "pairing-matched"
        PairingView.InGame -> "pairing-game"
        PairingView.Closed -> "pairing-closed"
        is PairingView.Watching -> "pairing-watching"
    }

/** Find Match, the search, the opponent, the way back to the game. */
@Composable
private fun PairingCard(state: ArenaState, model: ArenaModel, modifier: Modifier) {
    val view = state.pairingView
    val pairing = state.pairing
    val name = pairing.opponent?.displayName ?: "your opponent"
    Column(modifier.fillMaxWidth().testTag(view.tag), Arrangement.spacedBy(RcSpacing.s12)) {
        FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Arrangement.spacedBy(RcSpacing.s4)) {
            RcOverline(
                when (view) {
                    is PairingView.Watching -> "Spectating"
                    PairingView.InGame -> "Your game"
                    else -> "Your next pairing"
                },
            )
            RcText(
                if (view is PairingView.Watching) ArenaCopy.spectating(state.card?.players ?: 0, state.liveGames) else ArenaCopy.mine(state.me?.row),
                RcTextRole.Rating,
                Modifier.testTag("pairing-me"),
                color = RcTheme.colors.textSoft,
            )
        }
        state.notice?.let {
            RcBanner(
                it.text,
                tone = if (it.isWarning) RcBannerTone.Warn else RcBannerTone.Info,
                onClose = if (it.closes) model::dismissNotice else null,
            )
        }
        when (view) {
            PairingView.Idle -> {
                WideButton("Find Match", model::find, Modifier.testTag("find-match"), icon = RcIcon.TabPlay, enabled = state.canFind)
                when {
                    !state.isConnected -> Soft("Needs a connection.")
                    // Large text needs the room for the table; "About This Arena" has the rules.
                    !isLargeText() -> Soft(ArenaCopy.streak(state.me?.row))
                }
            }
            PairingView.Searching -> {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                    RcSpinner(size = RcSize.iconTab)
                    RcText(
                        if (state.isReconnecting) ArenaCopy.RESUMING else ArenaCopy.searching(state.rating, state.searched),
                        RcTextRole.Button,
                        Modifier.weight(1f),
                        color = RcTheme.colors.text,
                    )
                }
                if (state.isSearchSlow) Soft(ArenaCopy.SEARCHING_SLOW)
                WideButton("Cancel", model::cancelSearch, Modifier.testTag("cancel-search"), RcButtonVariant.Secondary)
                Announcement("Searching for an opponent")
            }
            PairingView.Matched -> {
                val color = if (pairing.color == Side.BLACK) "Black" else "White"
                Opponent(state, "vs $name", "You play $color · study starts in ${ArenaCopy.opensIn(pairing.countdown(state.now))}")
                WideButton("Go to Game", model::openGame, Modifier.testTag("go-to-game"), trailingIcon = RcIcon.Forward)
                Announcement("Opponent found: $name. You play $color.")
            }
            PairingView.InGame -> {
                Opponent(
                    state,
                    if (pairing.opponent == null) "You have a game in progress" else "You’re playing $name",
                    "Your clock keeps running.",
                )
                WideButton("Return to Game", model::openGame, Modifier.testTag("return-to-game"), trailingIcon = RcIcon.Forward)
            }
            PairingView.Closed -> Soft(ArenaCopy.CLOSED)
            is PairingView.Watching -> if (view.canJoin) {
                val until = state.card?.lateEntryMillis?.let { " until ${ArenaCopy.time(it)}" }.orEmpty()
                Soft("You’re watching. Late entries are open$until.")
                JoinArena(state, model, "Join the Arena", "arena-join")
            } else {
                Soft(if (state.isClosed) ArenaCopy.CLOSED else "You’re watching. Registration is closed.")
            }
        }
    }
}

@Composable
private fun Soft(text: String) {
    if (text.isNotEmpty()) RcText(text, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Opponent(state: ArenaState, title: String, note: String) = Row(
    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
    Arrangement.spacedBy(RcSpacing.s12),
    Alignment.CenterVertically,
) {
    val opponent = state.pairing.opponent
    if (opponent != null) PersonAvatar(opponent, size = RcSize.touchTarget)
    Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(title, RcTextRole.ButtonAuth, Modifier.alignByBaseline(), color = RcTheme.colors.text)
            opponent?.rating?.let { RcText("$it", RcTextRole.Rating, Modifier.alignByBaseline(), color = RcTheme.colors.textSoft) }
        }
        RcText(note, RcTextRole.Ui, color = RcTheme.colors.textSoft)
    }
}
