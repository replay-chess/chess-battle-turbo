package tech.playchess.replaychess.feature.game.model

import tech.playchess.replaychess.core.chess.pgn.Pgn
import tech.playchess.replaychess.core.chess.pgn.PgnGame
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.feature.game.bot.timeControl
import tech.playchess.replaychess.feature.game.bot.toChess
import java.time.Instant
import tech.playchess.replaychess.core.chess.rules.GameEnd as ChessEnd

/** The server's file also has the opening. Without it the moves on the screen make the same game. */
internal suspend fun GameStage.pgn(): String {
    if (isOnServer && services.session.state.value.entitlement?.entitled == true) {
        try {
            return services.api.send(PlayApi.gamePgn(ref)).data
        } catch (_: ApiException) {
            // Written here instead.
        }
    }
    return state.pgn("${services.config.siteOrigin}/game/$ref")
}

internal fun GameSnapshot.pgn(address: String): String {
    val line = GameLine.replay(startFen, moves).lineOrNull ?: GameLine.start(startFen)
    return Pgn.write(
        PgnGame(
            line = line,
            event = Pgn.event(mode.key),
            site = address,
            startedAt = Instant.ofEpochMilli(result?.endedAt ?: serverNow),
            white = players.w.displayName,
            black = players.b.displayName,
            end = result?.let { end -> end.method.toChess()?.let { ChessEnd(it, end.winner) } },
            timeControl = tc?.timeControl,
            clocksMillis = clocksMs,
            whiteElo = players.w.rating,
            blackElo = players.b.rating,
        ),
    )
}
