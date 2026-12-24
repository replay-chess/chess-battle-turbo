package tech.playchess.replaychess.core.realtime.wire

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.splitMoves
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.ViewerRole

// What the game screens ask of a `GameSnapshot`, the state that both `GET /api/games/{ref}` and the socket send.

/** The moves played in this game, in UCI. */
val GameSnapshot.moveList: List<String>
    get() = splitMoves(moves)

/** Half-moves since the start of a normal game: what `game:move`, the offers and the history view count in. */
val GameSnapshot.absolutePly: Int
    get() = startPly + moveList.size

/** The side the viewer plays; null for a spectator. */
val GameSnapshot.viewerSide: Side?
    get() = you.color.takeIf { you.role == ViewerRole.Player }

val GameSnapshot.isBotGame: Boolean
    get() = mode == GameMode.Bot || mode == GameMode.LegendBot

operator fun GameClocks.get(side: Side): Long = if (side == Side.WHITE) w else b

/** What [side] has left at [now], a time on the server's clock. Never below zero. */
fun GameClocks.remaining(side: Side, now: Long): Long = (this[side] - if (run == side) now - at else 0L).coerceAtLeast(0L)

internal fun GameClocks.with(side: Side, millis: Long): GameClocks = if (side == Side.WHITE) copy(w = millis) else copy(b = millis)

internal fun <T> Sides<T>.with(side: Side, value: T): Sides<T> = if (side == Side.WHITE) copy(w = value) else copy(b = value)
