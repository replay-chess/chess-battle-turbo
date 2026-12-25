package tech.playchess.replaychess.feature.review.shared

import tech.playchess.replaychess.core.board.game.RcMoveItem
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.review.GameGrades
import tech.playchess.replaychess.core.chess.review.GradedPlies
import tech.playchess.replaychess.core.chess.review.Moment
import tech.playchess.replaychess.core.chess.review.MomentBoard
import tech.playchess.replaychess.core.chess.review.MomentOutcome
import tech.playchess.replaychess.core.chess.review.MoveGrade
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.Judgement
import tech.playchess.replaychess.core.data.model.KeyMoment
import tech.playchess.replaychess.core.data.model.MomentResult
import tech.playchess.replaychess.core.data.model.PlayerKind
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.ReviewAnalysis
import tech.playchess.replaychess.core.data.model.ReviewPlayer
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcLightColors
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade

// From the shapes of the server to those of the chess core, the board and the design system.

/** Null for a grade that this version does not know. */
internal val Judgement.grade: MoveGrade? get() = MoveGrade.ofKey(key)

internal val MoveGrade.look: RcMoveGrade get() = RcMoveGrade.fromKey(key) ?: RcMoveGrade.Good

/** Moves in UCI with spaces between them. */
internal fun String.uciMoves(): List<String> = split(' ').filter(String::isNotEmpty)

/** Null when the start position cannot be read. */
internal fun reviewLine(startFen: String, startPly: Int, moves: String): ReviewLine? = try {
    ReviewLine(startFen, startPly, moves.uciMoves())
} catch (_: FenException) {
    null
}

internal fun ReviewAnalysis.graded(): GradedPlies = GradedPlies(gradedPlies, totalPlies, evals, best, j)

internal val Review.opponent: ReviewPlayer get() = players[you.opposite]

/** "1203", "1203?" while the rating is provisional, "≈1400" for the computer. */
internal val ReviewPlayer.ratingLabel: String?
    get() = rating?.let { "${if (kind == PlayerKind.Bot) "≈" else ""}$it${if (provisional) "?" else ""}" }

internal val ReviewPlayer.look: RcAvatarStyle
    get() = when {
        isYou -> RcAvatarStyle.Ink
        kind == PlayerKind.Bot -> RcAvatarStyle.Neutral
        else -> RcAvatarStyle.Gradient
    }

/** Null for a moment with a grade that this version does not know. */
internal fun KeyMoment.moment(): Moment? {
    val grade = judgement.grade ?: return null
    return Moment(ply, moveLabel, playedSan, grade, bestUci, bestSan, accept, line.uciMoves())
}

internal val MomentResult.outcome: MomentOutcome? get() = MomentOutcome.entries.firstOrNull { it.key == key }

internal val MomentOutcome.result: MomentResult get() = MomentResult.entries.first { it.key == key }

/** The board after [ply]; -1 is the start. */
internal fun ReviewLine.boardAfter(ply: Int, orientation: Side, grades: GameGrades? = null): BoardModel {
    val at = nearestPly(ply)
    val move = moves.getOrNull(at)
    val grade = grades?.gradeAt(at)
    return BoardModel(
        fen = fenAt(at + 1),
        orientation = orientation,
        lastMove = move?.let { UciMove(it.from, it.to) },
        check = checkAt(at + 1),
        badges = if (move != null && grade != null) mapOf(move.to to BoardBadge.Grade(grade.look)) else emptyMap(),
        transition = BoardTransition.Review,
    )
}

/** "White to move" */
internal fun ReviewLine.turnAfter(ply: Int): String = "${sideAt(nearestPly(ply) + 1).label} to move"

internal fun ReviewLine.items(grades: GameGrades?): List<RcMoveItem> =
    RcMoveItem.list(moves.map { it.san }, startPly, moves.indices.map { grades?.gradeAt(it)?.look })

/** [ply] counts from this game's start; the strip and the list count from White's first move. */
internal fun ReviewLine.itemPly(ply: Int): Int? = if (ply < 0) null else startPly + ply + 1

internal fun ReviewLine.plyOfItem(item: Int): Int = item - startPly - 1

/** The moment on the board: it takes a move only while the moment asks. */
internal fun MomentBoard.model(orientation: Side): BoardModel {
    val target = lastMove?.second
    val badges = if (target != null) listOfNotNull(badge?.let { target to BoardBadge.Grade(it.look) }).toMap() else emptyMap()
    return BoardModel(
        fen = fen,
        orientation = orientation,
        lastMove = lastMove?.let { (from, to) -> UciMove(from, to) },
        check = check,
        rings = rings.associateWith { RcLightColors.bad },
        highlights = found?.let { mapOf(it to RcHighlight.Green) }.orEmpty(),
        arrows = arrow?.let { (from, to) -> listOf(BoardArrow(from, to, BoardArrow.Paint.Custom(RcMoveGrade.Best.color))) }.orEmpty(),
        badges = badges,
        input = mover?.let { BoardInput.Move(it, targetsOf(fen)) } ?: BoardInput.None,
        transition = BoardTransition.Review,
    )
}

internal fun targetsOf(fen: String): Map<Square, List<Square>> = try {
    Chess(fen).destinations()
} catch (_: FenException) {
    emptyMap()
}
