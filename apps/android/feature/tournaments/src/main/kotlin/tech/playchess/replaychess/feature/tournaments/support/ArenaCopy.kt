package tech.playchess.replaychess.feature.tournaments.support

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.MyResults
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.TournamentPosition
import tech.playchess.replaychess.core.data.model.TournamentScoring
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.realtime.arena.SearchEnd
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode

/**
 * The words of the tournaments (`apps/web/features/tournaments/copy.ts`, docs/native/analysis/10 B.7), without its prices and
 * its browser words.
 */
internal object ArenaCopy {
    val rules = listOf(
        "Win 2 points, draw 1. Two wins in a row double the next.",
        "Pairing is automatic; leave any time between games.",
        "Every game gets a coach review.",
    )
    const val STUDY_LINE = "You get 30 seconds to study before the first move."
    const val TIE_BREAK = "Ties are broken by fewer games played, then by who joined first."
    const val FIRE = "Two wins in a row: the next win counts double"

    // Counts

    fun ordinal(n: Int): String = when {
        n % 100 in 11..13 -> "${n}th"
        n % 10 == 1 -> "${n}st"
        n % 10 == 2 -> "${n}nd"
        n % 10 == 3 -> "${n}rd"
        else -> "${n}th"
    }

    fun players(n: Int): String = if (n == 1) "1 player" else "$n players"

    fun games(n: Int): String = if (n == 1) "1 game" else "$n games"

    fun points(n: Int): String = if (n == 1) "1 point" else "$n points"

    /** "12 of 32 players · 20 places left" */
    fun places(players: Int, cap: Int?): String {
        if (cap == null) return players(players)
        val left = when (val free = maxOf(0, cap - players)) {
            0 -> "no places left"
            1 -> "1 place left"
            else -> "$free places left"
        }
        return "$players of $cap players · $left"
    }

    fun playersHeading(players: Int, cap: Int?): String = if (cap == null) "Players · $players" else "Players · $players of $cap"

    fun standingsHeading(players: Int, isFinal: Boolean): String =
        "${if (isFinal) "Final standings" else "Standings"} · ${players(players)}"

    fun seed(seed: Int?, of: Int): String = if (seed == null) "You’re in" else "You’re in · seed $seed of $of"

    /** "3rd · 14 pts · 6 games" */
    fun mine(row: StandingRow?): String =
        if (row == null) "0 pts · 0 games" else "${ordinal(row.rank)} · ${row.score} pts · ${games(row.games)}"

    fun spectating(players: Int, liveGames: Int): String = "${players(players)} · ${games(liveGames)} live"

    fun streak(row: StandingRow?): String = when {
        row == null || row.streak <= 0 && !row.fire -> "Win 2, draw 1. Two wins in a row double the next."
        row.fire || row.streak >= 2 -> "You’re on a streak: your next win counts double."
        else -> "Win 2, draw 1. You’re on a win, so another makes it 2× next game."
    }

    // The arena

    fun format(minutes: Int): String = "Arena · $minutes min"

    fun scoring(scoring: TournamentScoring): String = "Win ${scoring.win} · draw ${scoring.draw}"

    private fun sideToMove(position: TournamentPosition): String = "${position.sideToMove.label} to move"

    fun caption(position: TournamentPosition): String = "${position.label} · ${sideToMove(position)}"

    /** For TalkBack. */
    fun board(position: TournamentPosition): String = "${position.label}. ${sideToMove(position)}."

    fun pill(phase: TournamentPhase): String = when (phase) {
        TournamentPhase.Upcoming, TournamentPhase.Unknown -> "Upcoming"
        TournamentPhase.Lobby -> "Lobby"
        TournamentPhase.Live, TournamentPhase.Finishing -> "Live"
        TournamentPhase.Finished -> "Finished"
        TournamentPhase.Cancelled -> "Cancelled"
    }

    // Time. The app's words are English, its times have 24 hours like on the web.

    private val clock = DateTimeFormatter.ofPattern("HH:mm", Locale.UK)
    private val dayOfYear = DateTimeFormatter.ofPattern("d MMM", Locale.UK)
    private val weekday = DateTimeFormatter.ofPattern("EEE d MMM", Locale.UK)

    private fun at(millis: Long, zone: ZoneId) = Instant.ofEpochMilli(millis).atZone(zone)

    /** "19:30" on the clock of this phone. */
    fun time(millis: Long, zone: ZoneId = ZoneId.systemDefault()): String = clock.format(at(millis, zone))

    fun day(millis: Long, zone: ZoneId = ZoneId.systemDefault()): String = dayOfYear.format(at(millis, zone))

    /** "Today 19:30", "Tomorrow 19:30", "Fri 26 Dec · 19:30" */
    fun start(millis: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val today = at(now, zone).toLocalDate()
        return when (at(millis, zone).toLocalDate()) {
            today -> "Today ${time(millis, zone)}"
            today.plusDays(1) -> "Tomorrow ${time(millis, zone)}"
            else -> "${weekday.format(at(millis, zone))} · ${time(millis, zone)}"
        }
    }

    fun whenText(card: TournamentCard, now: Long, zone: ZoneId = ZoneId.systemDefault()): String = when (card.phaseAt(now)) {
        TournamentPhase.Live, TournamentPhase.Finishing -> card.endsMillis?.let { "Ends ${time(it, zone)}" } ?: "Live now"
        TournamentPhase.Finished -> "Finished ${day(card.finishedMillis, zone)}"
        TournamentPhase.Cancelled -> "Cancelled"
        TournamentPhase.Upcoming, TournamentPhase.Lobby, TournamentPhase.Unknown -> start(card.startsMillis, now, zone)
    }

    private fun secondsOf(millis: Long): Long = Math.ceilDiv(maxOf(0, millis), 1_000L)

    /** "4:12" */
    private fun minutes(seconds: Long): String = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"

    /** "2h 05m", "4:12", "3 days", "Started" */
    fun startsIn(millis: Long): String {
        if (millis <= 0) return "Started"
        val seconds = secondsOf(millis)
        val hours = seconds / HOUR
        return when {
            hours >= 48 -> "${hours / 24} days"
            hours > 0 -> "${hours}h ${(seconds % HOUR / 60).toString().padStart(2, '0')}m"
            else -> minutes(seconds)
        }
    }

    /** The same for the large clock of the lobby: "2:05:09". */
    fun countdown(millis: Long): String {
        val seconds = secondsOf(millis)
        return when {
            seconds >= 48 * HOUR -> "${seconds / (24 * HOUR)} days"
            seconds >= HOUR -> "${seconds / HOUR}:${minutes(seconds % HOUR).padStart(5, '0')}"
            else -> minutes(seconds)
        }
    }

    /** "18 minutes, 42 seconds", for TalkBack: the two largest parts. */
    fun spoken(millis: Long): String {
        val seconds = secondsOf(millis)
        val parts = listOf(
            seconds / (24 * HOUR) to "day",
            seconds / HOUR % 24 to "hour",
            seconds / 60 % 60 to "minute",
            seconds % 60 to "second",
        ).dropWhile { it.first == 0L }.take(2).filter { it.first > 0 }
        return parts.joinToString(", ") { (count, unit) -> if (count == 1L) "1 $unit" else "$count ${unit}s" }.ifEmpty { "0 seconds" }
    }

    private const val HOUR = 3_600L

    // Trouble

    const val PAUSED = "Arena pairing is paused for maintenance. Games in progress continue."
    const val JOIN_PAUSED = "Joining is paused for maintenance. Try again in a few minutes."
    const val CANCELLED_NOTICE = "This tournament was cancelled. Pick another one below."

    fun full(cap: Int?): String = if (cap == null) "All places are taken." else "All $cap places are taken."

    fun cancelled(reason: String?): String =
        if (reason == "not_enough_players") "Not enough players joined, so it didn’t start." else "It won’t take place."

    /** Why the arena did not start. */
    fun startFailed(error: ApiError): String = when (error.reason ?: error.code) {
        "not_host" -> "Only the host can start this tournament."
        "not_enough_players" -> "At least 2 players must join before you start."
        "already_started" -> "The arena has already started."
        "maintenance" -> "Starting is paused for maintenance. Try again in a few minutes."
        else -> if (error.isConnectionProblem) "You’re offline. The arena has not started." else "The arena didn’t start. Try again."
    }

    fun endFailed(error: ApiError): String =
        if (error.isConnectionProblem) "You’re offline. The arena goes on." else "The arena didn’t end. Try again."

    fun leaveFailed(error: ApiError): String = when {
        error.reason == "already_started" -> "The arena has started. You can stop searching, but your score stays."
        error.isConnectionProblem -> "You’re offline. You still have your place."
        else -> "That didn’t work. You still have your place; try again."
    }

    /** Why a join did not work. */
    fun joinFailed(error: ApiError, cap: Int?): String = when (error.reason ?: error.code) {
        "tournament_full" -> "The last place was just taken. ${full(cap)}"
        "registration_closed" -> "Late entries are over."
        "invite_required", "not_found" -> "This arena is by invitation. Open the invite link you were sent."
        "maintenance" -> JOIN_PAUSED
        else -> when {
            error.isConnectionProblem -> "You’re offline. Your place is not reserved yet."
            error.status == 429 -> "Too many tries. Wait a moment and join again."
            else -> "Couldn’t join. Your place is not reserved yet; try again."
        }
    }

    // Pairing

    fun searching(rating: Int?, elapsed: Long): String {
        val time = minutes(maxOf(0, elapsed) / 1_000)
        return if (rating == null) "Finding an opponent · $time" else "Finding an opponent near $rating · $time"
    }

    /** "0:05", for the match card. */
    fun opensIn(millis: Long): String = minutes(secondsOf(millis))

    const val SEARCHING_SLOW = "Few players are searching. Keep waiting or come back later."
    const val RESUMING = "Reconnecting… your search resumes"
    const val ENDING_SOON = "Under 2 minutes left. Games that start now still count; the arena closes when they finish."
    const val CLOSED = "Arena closed. Games in progress still count."
    const val NOT_CONNECTED = "Reconnecting to the arena. Try Find Match again in a moment."

    fun searchEnded(end: SearchEnd, score: Int?): String = when (end) {
        SearchEnd.Moved -> "You started another search, so this one stopped."
        SearchEnd.Removed -> "You can’t search in this arena right now."
        SearchEnd.LeftApp -> "Your search stopped when you left the app."
        SearchEnd.Ended, SearchEnd.Cancelled, SearchEnd.Maintenance ->
            if (score == null) "The arena has closed." else "The arena has closed. Your final score: $score."
    }

    fun findFailed(code: String): String = when (code) {
        "not_connected", "timeout" -> NOT_CONNECTED
        SocketErrorCode.RATE_LIMITED -> "You searched a moment ago. Try again in a few seconds."
        SocketErrorCode.ALREADY_IN_GAME -> "You have a game in progress. Finish it first."
        SocketErrorCode.MAINTENANCE, SocketErrorCode.DRAINING -> PAUSED
        SocketErrorCode.NOT_PARTICIPANT -> "Join the arena first."
        else -> "Couldn’t start the search. Try again."
    }
}

/** The sentences of the results (`copy.ts`). */
internal object ResultsCopy {
    fun headline(mine: MyResults): String =
        mine.rank?.let { "${ArenaCopy.ordinal(it)} of ${mine.of}" } ?: ArenaCopy.players(mine.of)

    /** "11 pts · 6 games · 4W 1D 1L · Blitz +11" */
    fun stats(mine: MyResults, pool: TimeClass): String = listOfNotNull(
        "${mine.score} pts",
        ArenaCopy.games(mine.games),
        "${mine.w}W ${mine.d}D ${mine.l}L",
        mine.ratingDelta?.let { "${pool.name} ${if (it >= 0) "+" else "−"}${Math.abs(it)}" },
    ).joinToString(" · ")

    fun story(mine: MyResults): String = listOfNotNull(
        mine.bestGame?.let { "Your best game: ${it.headline} against ${it.opponent.displayName}." },
        mine.coachMoments?.let { moments ->
            val count = when (moments) {
                0 -> "no moments"
                1 -> "1 moment"
                else -> "$moments moments"
            }
            "The coach flagged $count across your ${if (mine.games == 1) "game" else "${mine.games} games"}."
        },
        "Coach notes arrive when your reviews finish.".takeIf { mine.pendingAnalyses > 0 },
    ).joinToString(" ")

    fun points(n: Int): String = if (n > 0) "+$n" else "0"
}

/** What the app says to somebody without a membership. No price and no trial: the paywall asks the store for both (R11, R29). */
internal object MemberText {
    fun toJoin(reason: PaywallReason): String = when (reason) {
        PaywallReason.Required, PaywallReason.TrialAvailable ->
            "Joining an arena is part of the membership. Watching and results are open to everyone."
        PaywallReason.TrialUsed, PaywallReason.Expired ->
            "Your membership has ended. Renew it to join; watching and results stay open."
        PaywallReason.PaymentFailed -> "Your last payment didn’t go through. Update your payment method to join."
        PaywallReason.Paused -> "Your membership is paused. Resume it to join; watching and results stay open."
    }

    fun button(reason: PaywallReason): String = when (reason) {
        PaywallReason.Required, PaywallReason.TrialAvailable -> "See Membership"
        PaywallReason.TrialUsed, PaywallReason.Expired -> "Renew to Join"
        PaywallReason.PaymentFailed -> "Update Payment"
        PaywallReason.Paused -> "Resume to Join"
    }
}
