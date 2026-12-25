package tech.playchess.replaychess.feature.game.copy

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.GameArena
import tech.playchess.replaychess.core.realtime.wire.TournamentScore

/** The arena around a game (docs/native/analysis/10 part C). */
internal object ArenaCopy {
    const val ABORTED = "This game was aborted. No points either way."
    const val COUNTING = "Counting the arena points…"

    fun ordinal(n: Int): String = "$n" + when {
        n % 100 in 11..13 -> "th"
        n % 10 == 1 -> "st"
        n % 10 == 2 -> "nd"
        n % 10 == 3 -> "rd"
        else -> "th"
    }

    /** "18:42", "1:02:05" */
    fun left(millis: Long): String {
        val s = maxOf(0, (millis + 999) / 1000)
        fun two(n: Long) = n.toString().padStart(2, '0')
        return if (s >= 3600) "${s / 3600}:${two(s / 60 % 60)}:${two(s % 60)}" else "${s / 60}:${two(s % 60)}"
    }

    fun isClosed(arena: GameArena, now: Long): Boolean = arena.arenaClosed || arena.endsAt <= now

    /** "18:42 left · you’re 3rd · 14 pts" under the name of the arena. */
    fun strip(arena: GameArena, now: Long): String {
        if (isClosed(arena, now)) return "Arena closed · this game still counts"
        return buildList {
            add("${left(arena.endsAt - now)} left")
            val place = arena.place
            if (place == null) {
                add("${arena.of} ${if (arena.of == 1) "player" else "players"}")
            } else {
                add("you’re ${ordinal(place)}")
                arena.points?.let { add("$it pts") }
            }
        }.joinToString(" · ")
    }

    /** "+2 points · 2× streak · 3rd of 41 · 18:42 left in the arena" */
    fun result(score: TournamentScore, side: Side, now: Long): String {
        val mine = score.sides[side]
        val time = score.endsAt - now
        return listOfNotNull(
            "+${mine.points} ${if (mine.points == 1) "point" else "points"}",
            "2× streak".takeIf { mine.fire },
            mine.rank?.let { "${ordinal(it)} of ${score.of}" },
            if (score.arenaClosed || time <= 0) "the arena has closed" else "${left(time)} left in the arena",
        ).joinToString(" · ")
    }
}
