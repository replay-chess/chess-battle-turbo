package tech.playchess.replaychess.feature.learn.support

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.model.LegendCard
import tech.playchess.replaychess.core.data.model.LegendDetail
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.PositionCard
import tech.playchess.replaychess.core.data.model.isoMillis
import java.text.Normalizer
import java.text.NumberFormat
import java.util.Locale

/**
 * The words of the Learn screens that are built from data (docs/native/analysis/09 section 5). No Compose here, so every rule
 * can be tested.
 */
internal object LearnText {
    /** "3,149 openings", "1 legend". English on every phone. */
    fun count(n: Int, one: String): String =
        "${NumberFormat.getIntegerInstance(Locale.UK).format(n)} ${if (n == 1) one else one + "s"}"

    /** The parts that are there, with a middle dot between them. */
    fun line(vararg parts: String?): String =
        parts.mapNotNull { it?.trim() }.filter(String::isNotEmpty).joinToString(" · ")

    /** The same line for a place where it may break: never before a dot, and a short part ("1 lesson") stays whole. */
    fun breaking(line: String): String =
        line.split(" · ").joinToString("\u00A0· ") { if (it.length <= SHORT_PART) it.replace(' ', '\u00A0') else it }

    // Legends

    /** The order of the filter and of the guide. */
    val eras: List<EraKey> = listOf(EraKey.Romantic, EraKey.Classical, EraKey.Soviet, EraKey.Modern)

    fun era(era: EraKey?): String? = when (era) {
        EraKey.Romantic -> "Romantic"
        EraKey.Classical -> "Classical"
        EraKey.Soviet -> "Soviet"
        EraKey.Modern -> "Modern"
        EraKey.Unknown, null -> null
    }

    /** "1837–1884 · Romantic · Attack" */
    fun legendMeta(legend: LegendCard): String = line(span(legend.years), era(legend.eraKey), legend.style)

    /** "1837–1884 · New Orleans · Romantic era · Attack" */
    fun legendFacts(legend: LegendDetail): String =
        line(span(legend.card.years), legend.birthPlace, era(legend.card.eraKey)?.let { "$it era" }, legend.card.style)

    /** "12 positions · 5 lessons". Lessons are left out when there are none, positions when only lessons exist. */
    fun legendCounts(legend: LegendCard, showsLessons: Boolean = true): String {
        val lessons = if (showsLessons) legend.lessonsCount else 0
        return line(
            if (legend.positionsCount > 0 || lessons == 0) count(legend.positionsCount, "position") else null,
            if (lessons > 0) count(lessons, "lesson") else null,
        )
    }

    /** "Tal" from "Mikhail Tal". */
    fun shortName(name: String): String = name.split(Spaces).lastOrNull(String::isNotEmpty) ?: name

    /** "Tal’s". */
    fun possessive(name: String): String = "$name’s"

    /** "1936-1992" gives "1936–1992". */
    private fun span(years: String): String = years.replace('-', '–')

    // Positions

    /** "kingsideAttack" gives "Kingside attack". */
    fun theme(key: String): String =
        key.replace(Hump, "$1 $2").replace('_', ' ').lowercase(Locale.ROOT).replaceFirstChar(Char::uppercaseChar)

    /** "Wijk aan Zee · 1999". */
    fun event(event: String?, year: Int?, round: String? = null): String = line(event, year?.toString(), round)

    /** "Wijk aan Zee, 1999 · White to move". */
    fun positionRow(position: PositionCard): String = line(
        listOfNotNull(position.event?.trim(), position.year?.toString()).filter(String::isNotEmpty).joinToString(", "),
        toMove(position.sideToMove),
    )

    fun toMove(side: Side): String = "${side.label} to move"

    fun clock(seconds: ClockSeconds): TimeControl = TimeControl(seconds.initialSeconds, seconds.incrementSeconds)

    /** "5+3 Blitz". */
    fun clockTag(seconds: ClockSeconds): String {
        val clock = clock(seconds)
        return "${clock.label} ${clock.timeClass.wire.replaceFirstChar(Char::uppercaseChar)}"
    }

    // Openings

    /** "C50 · Open game · 1.e4 e5 2.Nf3". */
    fun openingFacts(opening: OpeningDetail): String =
        line(opening.eco, (EcoFamily.of(opening.family) ?: EcoFamily.of(opening.eco))?.label, opening.line)

    /** What is sent for a search of the openings: "1. e4 e5 2.Nf3" gives "e4 e5 nf3", at most 64 characters. */
    fun openingQuery(text: String): String = folded(folded(text).replace(MoveNumbers, " ")).take(MOST_QUERY).trim()

    // Search

    /** Without accents and capitals, with single spaces. */
    fun folded(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFKD)
        .replace(Accents, "")
        .lowercase(Locale.ROOT)
        .split(Spaces)
        .filter(String::isNotEmpty)
        .joinToString(" ")

    /** Every word that was typed starts a word of the name: "j pol" finds Judit Polgár. */
    fun matches(name: String, query: String): Boolean {
        val words = tokens(name)
        return tokens(query).all { typed -> words.any { it.startsWith(typed) } }
    }

    private fun tokens(text: String): List<String> = folded(text).split(' ', '-', '\'', '’', '.').filter(String::isNotEmpty)

    private const val MOST_QUERY = 64
    private const val SHORT_PART = 14
    private val Spaces = Regex("""\s+""")
    private val Accents = Regex("""\p{M}+""")
    private val Hump = Regex("""([a-z0-9])([A-Z])""")
    private val MoveNumbers = Regex("""\b\d+\.(?:\.\.)?""")
}

/** The five families of the ECO code, with the web's words (`apps/web/lib/catalog/eco.ts`). */
internal enum class EcoFamily(val title: String, val about: String, chip: String, val label: String) {
    A(
        "Flank Openings",
        "characterized by moves like 1.c4, 1.Nf3, or 1.f4, aiming to control the center indirectly",
        "Flank",
        "Flank opening",
    ),
    B(
        "Semi-Open Games",
        "where Black responds to 1.e4 with something other than 1...e5, including the Sicilian Defense, Caro-Kann, and Pirc",
        "Semi-open",
        "Semi-open game",
    ),
    C(
        "Open Games & French Defense",
        "beginning with 1.e4 e5 or 1.e4 e6, including the Italian Game, Ruy Lopez, and French Defense",
        "Open",
        "Open game",
    ),
    D(
        "Closed & Semi-Closed Games",
        "arising from 1.d4 d5, including the Queen’s Gambit, Slav Defense, and related systems",
        "Closed",
        "Closed game",
    ),
    E(
        "Indian Defences",
        "where Black responds to 1.d4 with 1...Nf6, including the Nimzo-Indian, Queen’s Indian, and King’s Indian",
        "Indian",
        "Indian defence",
    ),
    ;

    /** On the filter: "A · Flank". */
    val chip: String = "$name · $chip"

    /** The value of the API. */
    val key: String get() = name.lowercase(Locale.ROOT)

    /** "Flank Openings: characterized by …": before the first move of a line. */
    val intro: String get() = "$title: $about."

    companion object {
        /** From "C", "c" or "C50". */
        fun of(code: String?): EcoFamily? = code?.trim()?.firstOrNull()?.let { letter -> entries.firstOrNull { it.name[0] == letter.uppercaseChar() } }
    }
}

/** `availableFrom` of a position: true when there is no such day, or it has come. */
internal fun String?.isReached(now: Long): Boolean = this == null || (isoMillis() ?: 0) <= now

/** The prose of the server and of the lesson engine has straight apostrophes. */
internal fun String.curly(): String = replace('\'', '’')
