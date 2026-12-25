package tech.playchess.replaychess.feature.game.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcMoveItem
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardGhost
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTargets
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.splitMoves
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.designsystem.generated.RcEndBadge
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.game.RestartStage
import tech.playchess.replaychess.core.realtime.game.restartStage
import tech.playchess.replaychess.feature.game.model.GameStage

// What the board, the clocks and the move list show, computed from the game.

internal fun GameStage.orientation(view: GameViewState, whiteBelow: Boolean): Side {
    val below = if (whiteBelow) Side.WHITE else view.board.orientation
    return if (isFlipped) below.opposite else below
}

private fun SquarePair.move() = UciMove(Square.of(from), Square.of(to), null)

/** The board of this moment. The squares a piece may go to are computed once per position. */
@Composable
internal fun GameStage.boardModel(game: ClientGame, view: GameViewState, premoves: Boolean, whiteBelow: Boolean): BoardModel {
    val board = view.board
    val me = mySide
    val fen = game.state.fen
    val targets: BoardTargets = remember(fen, board.input, me) {
        when {
            me == null -> emptyMap()
            board.input == GameViewState.Board.Input.Move -> moveTargets(fen)
            board.input == GameViewState.Board.Input.Premove -> BoardModel.premoveTargets(fen, me)
            else -> emptyMap()
        }
    }
    val input = when {
        me == null -> BoardInput.None
        board.input == GameViewState.Board.Input.Move -> BoardInput.Move(me, targets)
        board.input == GameViewState.Board.Input.Premove && premoves -> BoardInput.Premove(me, targets)
        game.state.phase == GameTurnPhase.Study -> BoardInput.Locked(draws = true)
        else -> BoardInput.None
    }
    return remember(game, view, input, isFlipped, whiteBelow) { boardModel(game, view, input, orientation(view, whiteBelow)) }
}

private fun moveTargets(fen: String): BoardTargets = try {
    Chess(fen).destinations()
} catch (_: FenException) {
    emptyMap()
}

internal fun boardModel(game: ClientGame, view: GameViewState, input: BoardInput, orientation: Side): BoardModel {
    val board = view.board
    val ghost = board.ghost
    val premoves = listOfNotNull(ghost?.takeIf { it.kind == GameViewState.Ghost.Kind.Premove }?.squares?.move())
    val sent = ghost?.takeIf { it.kind == GameViewState.Ghost.Kind.Outbox }?.squares?.move()
    val hint = game.bot?.hint?.arrow?.takeIf { game.view == null && game.state.phase == GameTurnPhase.Playing }
    return BoardModel(
        fen = board.fen,
        orientation = orientation,
        lastMove = board.lastMove?.move(),
        check = board.checkSquare?.let(Square::parse),
        premoves = premoves,
        ghosts = if (sent == null) {
            BoardModel.ghostsOf(board.fen, premoves)
        } else {
            listOfNotNull(Fen.placement(board.fen)[sent.from]?.let { BoardGhost(it, sent.to) })
        },
        arrows = listOfNotNull(hint?.let { BoardArrow(it.move()) }),
        badges = board.badges.associate { Square.of(it.square) to BoardBadge.End(it.kind.badge) },
        isDimmed = board.dimmed,
        input = input,
        transition = when {
            game.view != null -> BoardTransition.Review
            game.animate -> BoardTransition.Normal
            else -> BoardTransition.None
        },
    )
}

private val GameViewState.Badge.Kind.badge: RcEndBadge
    get() = when (this) {
        GameViewState.Badge.Kind.Mate -> RcEndBadge.Mate
        GameViewState.Badge.Kind.Win -> RcEndBadge.Win
        GameViewState.Badge.Kind.Flag -> RcEndBadge.Flag
        GameViewState.Badge.Kind.Draw -> RcEndBadge.Draw
    }

/** [until] turns a moment of the game's clock into one of the phone's. */
internal fun clockFace(side: Side, game: ClientGame, now: Long, until: (Long) -> Long): RcClockFace {
    val s = game.state
    if (s.tc == null) return RcClockFace.Untimed
    if (!game.joined) return RcClockFace.Pending
    val left = maxOf(0, if (side == Side.WHITE) s.clocks.w else s.clocks.b)
    return when (s.phase) {
        GameTurnPhase.Study -> RcClockFace.Study
        GameTurnPhase.Ended -> RcClockFace.Stopped(left)
        GameTurnPhase.Playing -> when {
            game.restartStage(now) == RestartStage.Paused && s.frozen != null -> RcClockFace.Stopped(left)
            s.clocks.run == null -> RcClockFace.Idle(left)
            s.clocks.run == side -> RcClockFace.Running(until(s.clocks.at + left))
            else -> RcClockFace.Waiting(left)
        }
        else -> RcClockFace.Idle(left)
    }
}

internal val GameStage.moves: List<RcMoveItem> get() = RcMoveItem.list(GameStage.moveNames(state), state.startPly)

/** The moves of the real game before the start position. */
internal val GameStage.earlierMoves: List<RcMoveItem>
    get() {
        val prefix = state.prefix
        return RcMoveItem.list(splitMoves(prefix.sans), (prefix.startMoveNo - 1) * 2 + if (prefix.startsBlack) 1 else 0)
    }
