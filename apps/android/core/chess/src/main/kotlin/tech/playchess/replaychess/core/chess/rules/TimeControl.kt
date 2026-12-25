package tech.playchess.replaychess.core.chess.rules

/** `Game.timeClass` of the API. DAILY comes only from imported games. */
enum class TimeClass {
    BULLET,
    BLITZ,
    RAPID,
    CLASSICAL,
    DAILY,
    UNTIMED,
    UNKNOWN,
    ;

    /** The socket's word. */
    val wire: String get() = if (this == DAILY) "classical" else name.lowercase()

    /** Which rating a game counts for: 30+0 is stored CLASSICAL and rated as Rapid. Null: never rated. */
    val pool: RatingPool?
        get() = when (this) {
            BULLET -> RatingPool.BULLET
            BLITZ -> RatingPool.BLITZ
            RAPID, CLASSICAL -> RatingPool.RAPID
            DAILY, UNTIMED, UNKNOWN -> null
        }

    companion object {
        /** Either spelling: `BLITZ` or `blitz`. */
        fun ofWire(wire: String): TimeClass = entries.firstOrNull { it.name == wire.uppercase() } ?: UNKNOWN

        /** Null means no clock. */
        fun of(control: TimeControl?): TimeClass {
            if (control == null) return UNTIMED
            val estimated = control.initialSeconds + 40 * control.incrementSeconds
            return when {
                estimated < 180 -> BULLET
                estimated < 480 -> BLITZ
                estimated < 1_500 -> RAPID
                else -> CLASSICAL
            }
        }
    }
}

enum class RatingPool(val label: String) { BULLET("Bullet"), BLITZ("Blitz"), RAPID("Rapid") }

data class TimeControl(val initialSeconds: Int, val incrementSeconds: Int) {
    val initialMillis: Long get() = initialSeconds * 1_000L
    val incrementMillis: Long get() = incrementSeconds * 1_000L
    val timeClass: TimeClass get() = TimeClass.of(this)

    /** "5+3"; "15s+0" when the start is not a number of minutes. It is also the preset key of the API. */
    val label: String
        get() = (if (initialSeconds % 60 == 0) "${initialSeconds / 60}" else "${initialSeconds}s") + "+$incrementSeconds"

    /** "Blitz 5+3". */
    val fullLabel: String get() = "${timeClass.pool?.label.orEmpty()} $label".trim()

    /** "5 min + 3 s per move", "1 min per side". */
    val longLabel: String
        get() {
            val base = if (initialSeconds % 60 == 0) "${initialSeconds / 60} min" else "$initialSeconds s"
            return if (incrementSeconds > 0) "$base + $incrementSeconds s per move" else "$base per side"
        }

    val isPreset: Boolean get() = this in PRESETS

    companion object {
        /** The nine time controls of Play, in the order they are shown. */
        val PRESETS: List<TimeControl> = listOf(
            TimeControl(60, 0),
            TimeControl(120, 1),
            TimeControl(180, 0),
            TimeControl(180, 2),
            TimeControl(300, 0),
            TimeControl(300, 3),
            TimeControl(600, 0),
            TimeControl(900, 10),
            TimeControl(1_800, 0),
        )

        /** By its key such as "5+3"; null when it is not one of the nine. */
        fun preset(key: String): TimeControl? = PRESETS.firstOrNull { it.label == key }

        /** "Blitz 5+3", or "Untimed" for null. */
        fun fullLabel(control: TimeControl?): String = control?.fullLabel ?: "Untimed"
    }
}

/** Seconds to look at a start position before the clocks run: 30 for any position but the usual one. */
fun studySecondsFor(startFen: String): Int = if (Fen.epdOf(startFen) == Fen.epdOf(INITIAL_FEN)) 0 else 30
