package tech.playchess.replaychess.feature.profile

import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.HeadToHead
import tech.playchess.replaychess.core.data.model.Milestone
import tech.playchess.replaychess.core.data.model.PlayerKind
import tech.playchess.replaychess.core.data.model.PublicPlayer
import tech.playchess.replaychess.core.data.model.RatingHistory
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.designsystem.chart.RcRatingPoint
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs

/** The words and numbers of a profile (`apps/web/features/profile/{copy,model}.ts`). */
internal object ProfileText {
    private const val CUT_AT = 79
    private val day = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH)
    private val time = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)
    private val month = DateTimeFormatter.ofPattern("MMM yyyy", Locale.ENGLISH)

    /** "Blitz 1184 · 412 games incl. imported · Chess.com" */
    fun meta(player: PublicPlayer, isOwn: Boolean): String = listOfNotNull(
        player.headline?.let { headline ->
            val provisional = player.ratings[headline.label.lowercase(Locale.ROOT)]?.provisional == true
            "${headline.label} ${rating(headline.rating, provisional)}"
        },
        player.gamesTotal?.let { total ->
            val imported = isOwn && (player.gamesImported ?: 0) > 0
            count(total, "game") + if (imported) " incl. imported" else ""
        },
        player.linked.firstOrNull { it.provider != AccountProvider.Unknown }?.provider?.title,
    ).joinToString(" · ")

    fun joined(iso: String): String? = instant(iso)?.let { "Joined ${month.format(it.atZone(ZoneOffset.UTC))}" }

    fun rating(rating: Int, provisional: Boolean): String = if (provisional) "$rating?" else "$rating"

    fun number(number: Int): String = NumberFormat.getIntegerInstance(Locale.ENGLISH).format(number)

    /** "1 game", "2,345 games" */
    fun count(number: Int, one: String, many: String = one + "s"): String = "${number(number)} ${if (number == 1) one else many}"

    fun day(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = instant(iso)?.let { day.format(it.atZone(zone)) }.orEmpty()

    fun time(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = instant(iso)?.let { time.format(it.atZone(zone)) }.orEmpty()

    private fun instant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

    fun word(result: GameResult): String = when (result) {
        GameResult.Win -> "Win"
        GameResult.Loss -> "Loss"
        GameResult.Draw, GameResult.Unknown -> "Draw"
    }

    fun tone(result: GameResult): RcTone = when (result) {
        GameResult.Win -> RcTone.Good
        GameResult.Loss -> RcTone.Bad
        GameResult.Draw, GameResult.Unknown -> RcTone.Neutral
    }

    /** The second line of a game's row. */
    fun about(row: GameRow): String = row.headline ?: row.positionTitle ?: row.opening?.name ?: row.tc.label

    /** A bot and a legend have no rating of ours, only an estimate. */
    fun opponentRating(row: GameRow): String? = row.opponent.rating?.let { value ->
        if (row.opponent.kind == PlayerKind.Bot || row.opponent.kind == PlayerKind.Legend) "≈$value" else rating(value, row.opponent.provisional)
    }

    /** What TalkBack says for a row. */
    fun spoken(row: GameRow): String {
        val outcome = when (row.result) {
            GameResult.Win -> "Won against"
            GameResult.Loss -> "Lost to"
            GameResult.Draw, GameResult.Unknown -> "Drew with"
        }
        val rated = row.opponent.rating?.let { ", rated $it" }.orEmpty()
        val delta = row.ratingDelta?.let { "rating ${if (it < 0) "minus" else "plus"} ${abs(it)}" }
        return listOfNotNull("$outcome ${row.opponent.name}$rated", about(row), row.playedAtLabel.ifEmpty { null }, delta).joinToString(", ")
    }

    fun score(games: HeadToHead): String =
        "${count(games.wins, "win")}, ${count(games.draws, "draw")}, ${count(games.losses, "loss", "losses")}"

    /** The server cuts these sentences after 80 characters, also in the middle of a word. */
    fun sentence(text: String): String {
        val words = text.replaceFirstChar(Char::uppercaseChar)
        if (text.length < CUT_AT || text.last() in ".!?") return words
        return words.substringBeforeLast(' ').trimEnd(',', ';', ':') + "…"
    }

    /** The first letters of a name that nobody has, to look for similar ones. */
    fun suggestion(missing: String): String = missing.trim('@', ' ').let { it.take(it.length.coerceIn(2, 4)) }
}

internal val AccountProvider.title: String
    get() = if (this == AccountProvider.Lichess) "Lichess" else "Chess.com"

internal val TimeClass.title: String
    get() = key.replaceFirstChar(Char::uppercaseChar)

/** The three that a profile shows. The player's own best one joins them when it is another one. */
internal fun poolsWith(own: TimeClass?): List<TimeClass> {
    val three = listOf(TimeClass.Bullet, TimeClass.Blitz, TimeClass.Rapid)
    val isExtra = own != null && own !in three && own != TimeClass.Unknown && own != TimeClass.Untimed
    return if (isExtra) three + own else three
}

internal fun RatingHistory.chart(): List<RcRatingPoint> = points.map { RcRatingPoint(it.epochSeconds, it.rating) }

/** The picture of a milestone, and the pale one before it is reached. */
internal val Milestone.art: RcArt?
    get() {
        val (reached, before) = when {
            kind == "FIRST_REVIEW" -> RcArt.MsFirstReview to RcArt.MsFirstReviewLocked
            kind == "RATING_PEAK" -> RcArt.MsRatingPeak to RcArt.MsRatingPeakLocked
            kind == "MATE_LIKE_LEGEND" -> RcArt.MsMateLegend to RcArt.MsMateLegendLocked
            kind == "LEGEND_SET" -> RcArt.MsLegendSet to RcArt.MsLegendSetLocked
            kind == "TOURNAMENT_PODIUM" -> RcArt.MsPodium to RcArt.MsPodiumLocked
            kind.startsWith("REVIEWS_") -> RcArt.MsReviews100 to RcArt.MsReviews100Locked
            kind.startsWith("STREAK_") -> RcArt.MsStreak7 to RcArt.MsStreak7Locked
            kind.startsWith("BANK_FIXED_") -> RcArt.MsBank50 to RcArt.MsBank50Locked
            else -> null to RcArt.MilestoneLocked
        }
        return if (achievedAt == null) before else reached
    }

/** For a kind of milestone that has no picture. */
internal val Milestone.icon: RcIcon
    get() = when {
        kind == "RATING_PEAK" -> RcIcon.Leader
        kind == "MATE_LIKE_LEGEND" || kind == "LEGEND_SET" -> RcIcon.TabLearn
        kind == "TOURNAMENT_PODIUM" -> RcIcon.Tournaments
        kind.startsWith("STREAK_") -> RcIcon.Streak
        kind.startsWith("BANK_FIXED_") -> RcIcon.MistakeBank
        kind.contains("REVIEW") -> RcIcon.TabReview
        else -> RcIcon.Star
    }
