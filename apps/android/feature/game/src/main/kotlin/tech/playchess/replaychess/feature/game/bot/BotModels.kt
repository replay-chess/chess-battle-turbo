package tech.playchess.replaychess.feature.game.bot

import tech.playchess.replaychess.core.chess.bot.Ladder
import tech.playchess.replaychess.core.chess.clock.Clocks
import tech.playchess.replaychess.core.chess.game.CheckpointBody
import tech.playchess.replaychess.core.chess.game.ClaimedResult
import tech.playchess.replaychess.core.chess.game.CompleteBody
import tech.playchess.replaychess.core.chess.game.GameResult
import tech.playchess.replaychess.core.chess.game.LocalGameStart
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Descriptions
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.data.model.Assists
import tech.playchess.replaychess.core.data.model.CompletionResult
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameBot
import tech.playchess.replaychess.core.data.model.GameCheckpoint
import tech.playchess.replaychess.core.data.model.GameClock
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameCompletion
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameHeader
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GamePlayer
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.GameViewer
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.model.ViewerRole
import tech.playchess.replaychess.core.data.service.DeviceGame
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.isBotGame
import tech.playchess.replaychess.core.realtime.wire.moveList
import tech.playchess.replaychess.core.realtime.wire.remaining
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.core.chess.rules.EndMethod as ChessEndMethod

// Between the types of the engine's side (core:chess) and those of the server (core:data).

internal val GameClock.timeControl: TimeControl get() = TimeControl((initialMs / 1000).toInt(), (incrementMs / 1000).toInt())

/** Null for a method that this version does not know. */
internal fun EndMethod.toChess(): ChessEndMethod? = ChessEndMethod.entries.firstOrNull { it.wire == key }

internal fun ChessEndMethod.toModel(): EndMethod = EndMethod.entries.firstOrNull { it.key == wire } ?: EndMethod.Unknown

internal fun CheckpointBody.toModel() = GameCheckpoint(rev, moves, clocksMs, Assists(assists.hints, assists.undos))

internal fun CompleteBody.toModel() = GameCompletion(
    rev = rev,
    moves = moves,
    clocksMs = clocksMs,
    result = when (result) {
        ClaimedResult.WHITE -> CompletionResult.White
        ClaimedResult.BLACK -> CompletionResult.Black
        ClaimedResult.DRAW -> CompletionResult.Draw
        ClaimedResult.ABORTED -> CompletionResult.Aborted
    },
    method = method.toModel(),
    assists = Assists(assists.hints, assists.undos),
    endedAtClient = endedAtClient,
    finalClocksMs = finalClocksMs?.let { Sides(it.w, it.b) },
)

/** Null for a game that is not the reader's own against the engine. */
internal fun GameDetail.toBotGame(): BotGameStart? {
    val state = snapshot
    val me = state.viewerSide ?: return null
    if (!state.isBotGame) return null
    val control = state.tc?.timeControl
    val now = state.serverNow
    return BotGameStart(
        local = LocalGameStart(
            ref = state.ref,
            startFen = state.startFen,
            human = me,
            timeControl = control,
            moves = state.moveList,
            clocksMillis = state.clocksMs,
            clocks = if (control == null) {
                null
            } else {
                Clocks(state.clocks.remaining(Side.WHITE, now), state.clocks.remaining(Side.BLACK, now), null, now)
            },
            studyMillis = state.study?.takeIf { state.phase == GameTurnPhase.Study }?.let { maxOf(0, it.endsAt - now) },
            rev = state.rev,
            result = if (state.phase != GameTurnPhase.Ended) {
                null
            } else {
                val end = state.result
                GameResult(
                    GameEnd(end?.method?.toChess() ?: ChessEndMethod.ABORTED, end?.winner),
                    end?.ply ?: state.absolutePly,
                    end?.endedAt ?: state.updatedAt,
                )
            },
        ),
        botElo = state.bot?.elo ?: Ladder.FALLBACK_ELO,
        isLegend = state.legend != null,
    )
}

internal fun DeviceGame.toBotGame() = BotGameStart(
    local = LocalGameStart(
        ref = ref,
        startFen = startFen,
        human = human,
        timeControl = clock?.let { TimeControl(it.initialSeconds, it.incrementSeconds) },
    ),
    botElo = botElo,
    isOnServer = false,
)

/** The picture that the server would give of a game that only this phone knows. */
internal fun DeviceGame.toSnapshot(me: MeData?, now: Long): GameSnapshot {
    val control = clock?.let { TimeControl(it.initialSeconds, it.incrementSeconds) }
    val engineName = "Engine $botElo"
    val own = me?.user
    val name = own?.name ?: "You"
    val person = GamePlayer(ref = own?.ref, displayName = name, initials = Descriptions.initials(name), avatarUrl = own?.avatarUrl)
    val engine = GamePlayer(displayName = engineName, initials = "E", rating = botElo, isBot = true)
    val chess = Chess(startFen)
    val initial = control?.initialMillis ?: 0
    return GameSnapshot(
        ref = ref,
        serverNow = now,
        mode = GameMode.Bot,
        timeClass = TimeClass.entries.firstOrNull { it.key == tech.playchess.replaychess.core.chess.rules.TimeClass.of(control).wire }
            ?: TimeClass.Unknown,
        tc = control?.let { GameClock(it.initialMillis, it.incrementMillis, it.label) },
        header = GameHeader(right = GameCopy.botTitle(engineName)),
        startFen = startFen,
        startPly = Fen.startPlyOf(startFen),
        fen = startFen,
        turn = chess.turn,
        inCheck = chess.isCheck,
        phase = GameTurnPhase.Playing,
        clocks = GameClocks(initial, initial, null, now),
        players = if (human == Side.WHITE) Sides(person, engine) else Sides(engine, person),
        you = GameViewer(ViewerRole.Player, human),
        bot = GameBot(botElo, engineName),
    )
}
