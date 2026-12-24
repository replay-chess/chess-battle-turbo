package tech.playchess.replaychess.core.realtime.queue

import tech.playchess.replaychess.core.chess.rules.RatingPool
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import kotlin.math.abs
import kotlin.random.Random

/** The strengths of the Play hub's bots (port of `HUB_BOT_STEPS`). */
val BOT_STRENGTHS: List<Int> = listOf(400, 800, 1200, 1600, 2000)

/** The strength nearest to [rating]; between two it is the lower one. */
fun nearestBotStrength(rating: Int): Int = BOT_STRENGTHS.minBy { abs(it - rating) }

/** Which rating a game with this clock counts for. 30+0 counts as Rapid. */
val ClockPreset.ratingPool: TimeClass
    get() = when (TimeControl(initialSeconds, incrementSeconds).timeClass.pool) {
        RatingPool.BULLET -> TimeClass.Bullet
        RatingPool.BLITZ -> TimeClass.Blitz
        RatingPool.RAPID, null -> TimeClass.Rapid
    }

/**
 * The game against the engine that is offered when nobody came (port of `fallbackTarget`): the same start, the same clock, the
 * colour that was asked for and a bot near [rating].
 *
 * @param position the reference of the legend position; null: the usual start
 */
fun QueueSearch.botGame(rating: Int, position: String?, random: Random = Random.Default): NewGame = NewGame(
    mode = GameMode.Bot,
    start = if (position == null) GameStart.Initial else GameStart.Position(position),
    color = when (color) {
        ColorChoice.White -> NewGameColor.White
        ColorChoice.Black -> NewGameColor.Black
        ColorChoice.Random -> if (random.nextBoolean()) NewGameColor.White else NewGameColor.Black
    },
    botElo = nearestBotStrength(rating),
    tc = ClockSeconds(clock.initialSeconds, clock.incrementSeconds),
)
