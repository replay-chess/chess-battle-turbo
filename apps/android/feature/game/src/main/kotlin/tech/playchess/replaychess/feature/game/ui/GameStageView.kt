package tech.playchess.replaychess.feature.game.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcMoveField
import tech.playchess.replaychess.core.board.game.RcMoveList
import tech.playchess.replaychess.core.board.game.RcMoveStrip
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerAway
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.game.RcPlayerOutcome
import tech.playchess.replaychess.core.board.game.RcViewingBar
import tech.playchess.replaychess.core.board.game.rememberScreenReader
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.data.model.BoardOrientation
import tech.playchess.replaychess.core.data.model.GamePlayer
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.PremoveMode
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.generated.RC_CHROME_MAX_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RC_TALL_FONT_SCALE
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.game.viewState
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.LegendCopy
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.isPlayingNow

/** The open game: board, players, and what the moment needs under them. Everything is drawn from one [GameViewState]. */
@Composable
internal fun GameStageView(stage: GameStage) {
    val navigator = LocalNavigator.current
    // Read once: a picture shows one state.
    stage.moment
    val game = stage.controller.game
    val view = game.viewState(stage.controller.now)
    val prefs by stage.services.prefs.preferences.collectAsState()
    val asksToLeave = !stage.isBot && game.isPlayingNow
    val back = { if (asksToLeave) stage.question = GameStage.Question.Leave else navigator.pop() }
    BackHandler(asksToLeave, back)
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .then(if (game.isPlayingNow) Modifier.keepScreenOn() else Modifier)
            .gameInsets()
            .imePadding(),
    ) {
        // Lying on its side, a phone has no room above the board.
        val isLow = maxWidth > maxHeight && maxHeight < RcSize.compactStageHeight
        val picture = StagePicture(stage, game, view, prefs, back)
        Column {
            if (!isLow) picture.TopBar()
            BoxWithConstraints(Modifier.weight(1f)) {
                val foot = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
                val layout = StageLayout(maxWidth, maxHeight, foot)
                if (layout.isSide) picture.Side(layout, holdsTopBar = isLow) else picture.Stack(layout)
            }
        }
        Spoken(stage.spoken)
    }
    GameSheets(stage, view)
}

/** What TalkBack says by itself. Words that cannot wait have a place of their own. */
@Composable
private fun Spoken(speech: GameStage.Speech) {
    Spacer(
        Modifier.size(RcStroke.hairline).semantics {
            liveRegion = LiveRegionMode.Assertive
            contentDescription = if (speech.isUrgent) speech.text else ""
        },
    )
}

/** One picture of the game, in the parts that both layouts use. */
private class StagePicture(
    private val stage: GameStage,
    private val game: ClientGame,
    private val view: GameViewState,
    private val prefs: Preferences,
    private val back: () -> Unit,
) {
    private val whiteBelow = prefs.board.orientation == BoardOrientation.White
    private val showsCard = view.zone == GameViewState.Zone.Result && !stage.isBrowsing

    @Composable
    fun Stack(layout: StageLayout) {
        // On a short screen, and with large text, the card would push the board away: it opens over it, once.
        val isTight = layout.isCompact || LocalDensity.current.fontScale >= RC_TALL_FONT_SCALE
        val hasCard = showsCard && !isTight
        val opensCard = showsCard && isTight
        LaunchedEffect(opensCard) { if (opensCard) stage.openCardOnce() }
        StageStack(
            above = { Seat(isTop = true, layout) },
            board = { Board() },
            beneath = { Seat(isTop = false, layout) },
            below = {
                if (hasCard) {
                    GameOverCard(stage, view)
                } else {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        Strip()
                        StageZone(stage, game, view, layout.isCompact)
                    }
                }
            },
            bottom = { if (!hasCard) Bottom() },
            card = StageLayout.CARD.takeIf { hasCard },
            modifier = Modifier.fillMaxSize(),
        )
    }

    @Composable
    fun Side(layout: StageLayout, holdsTopBar: Boolean) {
        val side = layout.board(zone = 0.dp)
        Row(Modifier.fillMaxSize()) {
            Column(Modifier.align(Alignment.CenterVertically).padding(bottom = layout.foot).width(side)) {
                Seat(isTop = true, layout)
                Board(Modifier.size(side))
                Seat(isTop = false, layout)
            }
            VerticalDivider(Modifier.fillMaxHeight(), RcStroke.hairline, RcTheme.colors.border)
            Column(Modifier.weight(1f).fillMaxHeight()) {
                if (holdsTopBar) TopBar()
                if (showsCard) {
                    GameOverCard(stage, view, Modifier.weight(1f))
                } else {
                    val moves = stage.moves
                    if (moves.isEmpty()) {
                        Spacer(Modifier.weight(1f))
                    } else {
                        RcMoveList(
                            moves,
                            game.view ?: game.state.absolutePly,
                            stage::show,
                            Modifier.weight(1f),
                            earlier = stage.earlierMoves,
                            mutesEarlier = stage.legend != null,
                            contentPadding = PaddingValues(horizontal = RcSpacing.s16, vertical = RcSpacing.s8),
                        )
                    }
                    Column(Modifier.heightIn(max = layout.height * ZONE_SHARE).verticalScroll(rememberScrollState())) {
                        if (view.zone == GameViewState.Zone.Viewing) ViewingBar()
                        StageZone(stage, game, view, layout.isCompact)
                    }
                    Bottom()
                }
            }
        }
    }

    @Composable
    fun TopBar() {
        val legend = stage.legend
        RcTopBar(
            title = if (legend == null) GameCopy.title(game.state) else LegendCopy.title(legend, game.state.position?.name),
            leading = { RcBackButton(null, back) },
        ) {
            if (view.zone == GameViewState.Zone.Result) {
                RcChromeFontScale {
                    RcButton(
                        if (stage.isBrowsing) "Result" else "Moves",
                        stage::toggleBrowsing,
                        Modifier.padding(end = RcSpacing.s8).testTag("game-browse"),
                        variant = RcButtonVariant.Text,
                        size = RcButtonSize.Small,
                    )
                }
            }
        }
    }

    @Composable
    private fun Board(modifier: Modifier = Modifier) {
        val model = stage.boardModel(game, view, prefs.board.premove != PremoveMode.Off, whiteBelow)
        // Someone who looks at an earlier move, or at the end of the own game, is not a spectator.
        val label = stage.mySide?.takeIf { model.input == BoardInput.None }?.let { "Board. You are ${it.label}." }
        RcBoard(model, modifier, label = label, announcement = stage.spoken.takeIf { !it.isUrgent }?.text, onEvent = stage::onBoard)
    }

    @Composable
    private fun Seat(isTop: Boolean, layout: StageLayout) {
        val isMineBelow = stage.orientation(view, whiteBelow) == view.me.side
        val isMe = isTop != isMineBelow
        PlayerSeat(stage, game, view, if (isMe) view.me else view.opponent, isMe, isTop, layout, prefs.pieces.materialDiff)
    }

    @Composable
    private fun Strip() {
        val moves = stage.moves
        if (view.zone == GameViewState.Zone.Viewing && game.state.phase != GameTurnPhase.Ended) {
            ViewingBar()
        } else if (moves.isNotEmpty()) {
            RcMoveStrip(moves, game.view ?: game.state.absolutePly, stage::show, onList = { stage.sheet = GameStage.Sheet.Moves })
        }
    }

    @Composable
    private fun ViewingBar() {
        val label = GameCopy.viewing(game.view ?: 0, game.state.startPly, GameStage.moveNames(game.state))
        val isRunning = game.state.tc != null && game.state.clocks.run != null
        RcViewingBar(
            "Viewing $label${if (isRunning) " · clock running" else ""}",
            { stage.show(null) },
            isFlashing = game.flashBackToLive || stage.device?.movedWhileViewing == true,
        )
    }

    @Composable
    private fun Bottom() {
        Column(Modifier.fillMaxWidth()) {
            GameOffers(stage, view)
            if (rememberScreenReader() && view.board.input == GameViewState.Board.Input.Move) {
                RcMoveField(
                    view.board.fen,
                    stage.controller::move,
                    Modifier.padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s8),
                )
            }
            GameControls(stage, game, view)
        }
    }
}

/** One player: who it is, how they are, and their clock. */
@Composable
private fun PlayerSeat(
    stage: GameStage,
    game: ClientGame,
    view: GameViewState,
    bar: GameViewState.Bar,
    isMe: Boolean,
    isTop: Boolean,
    layout: StageLayout,
    showsMaterial: Boolean,
) {
    val isCompact = layout.isCompact
    if (bar.state == GameViewState.BarState.Skeleton) return RcPlayerBarSkeleton(compact = isCompact)
    val seat = game.state.players[bar.side]
    val playsAs = stage.playsAs
    val name = if (isMe || playsAs == null) seat.displayName else stage.seats.opponent
    val grace = seat.graceEndsAt?.takeIf { !isMe && view.zone == GameViewState.Zone.Disconnected }
    RcPlayerBar(
        player = RcPlayer(
            name = name,
            rating = seat.shownRating.takeIf { playsAs == null },
            playsAs = playsAs?.me?.takeIf { isMe },
            picture = rememberPicture(seat.avatarUrl),
            seed = seat.ref ?: name,
            style = if (seat.isBot) RcAvatarStyle.Neutral else RcAvatarStyle.Gradient,
            // Not "E1" for "Engine 1200".
            initials = "E".takeIf { seat.isBot && playsAs == null },
        ),
        boardEdge = if (isTop) BoardEdge.Bottom else BoardEdge.Top,
        note = GameCopy.note(bar, showsMaterial, isNarrow = layout.seat < NARROW_SEAT * LocalDensity.current.fontScale.coerceIn(1f, RC_CHROME_MAX_FONT_SCALE)),
        outcome = when (bar.tag) {
            GameViewState.Tag.Won -> RcPlayerOutcome.Won
            GameViewState.Tag.Lost -> RcPlayerOutcome.Lost
            GameViewState.Tag.Draw -> RcPlayerOutcome.Draw
            null -> null
        },
        away = grace?.let { RcPlayerAway(stage.until(it)) },
        isDimmed = bar.state == GameViewState.BarState.Disconnected,
        isToMove = view.tick == bar.side || (view.tick == null && bar.sub == GameViewState.SubLine.YourMove),
        clock = clockFace(bar.side, game, stage.controller.now, stage::until),
        clockLabel = "$name’s clock",
        compact = isCompact,
    )
}

/** Under this a player bar cuts "Your move · clock not started". */
private val NARROW_SEAT = 400.dp

/** The part of the panel beside the board that words may take from the moves. */
private const val ZONE_SHARE = 0.5f

/** "≈1200" for an engine whose name does not say it already. */
private val GamePlayer.shownRating: String?
    get() {
        val value = rating ?: return null
        if (!isBot) return GameCopy.rating(value, provisional)
        return if ("$value" in displayName) null else "≈$value"
    }

/** Null until the picture is there: then the initials stand in its place. */
@Composable
private fun rememberPicture(url: String?): Painter? {
    if (url == null) return null
    val painter = rememberAsyncImagePainter(url)
    val state by produceState<AsyncImagePainter.State>(AsyncImagePainter.State.Empty, painter) { painter.state.collect { value = it } }
    return painter.takeIf { state is AsyncImagePainter.State.Success }
}
