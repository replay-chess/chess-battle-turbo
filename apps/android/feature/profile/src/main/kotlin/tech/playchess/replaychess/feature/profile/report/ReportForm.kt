package tech.playchess.replaychess.feature.profile.report

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.HeadToHeadGame
import tech.playchess.replaychess.core.data.model.Report
import tech.playchess.replaychess.core.data.model.ReportReason
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.feature.profile.ProfileText
import java.time.ZoneId

/** What the sheet asks for each thing that can be reported, and the body it sends (`packages/contracts/src/http/reports.ts`). */
internal data class ReportForm(
    val target: ReportTarget,
    val reason: ReportReason = reasonsOf(target).first().first,
    /** A player only: the game it happened in. */
    val game: String? = null,
) {
    val title: String
        get() = when (target) {
            is ReportTarget.Player -> "Report ${target.name}"
            is ReportTarget.Game -> "Report ${target.name}"
            is ReportTarget.Tournament -> "Report Tournament"
            is ReportTarget.CoachAnswer -> "Report Answer"
            is ReportTarget.SharedPosition, is ReportTarget.Mistake, is ReportTarget.Puzzle -> "Report Position"
        }

    val subject: String?
        get() = when (target) {
            is ReportTarget.Tournament -> target.name
            is ReportTarget.Game -> "About this game"
            is ReportTarget.CoachAnswer -> "The coach’s answers are written by AI. Tell us what is wrong with this one."
            else -> null
        }

    val reasons: List<Pair<ReportReason, String>> get() = reasonsOf(target)

    /** Whom the person can block after the report. */
    val player: Person?
        get() = when (target) {
            is ReportTarget.Player -> target.username?.let { Person(it, target.name) }
            is ReportTarget.Game -> target.username?.let { Person(it, target.name) }
            else -> null
        }

    /** A game cannot be reported for a bad name. */
    val takesGame: Boolean get() = target is ReportTarget.Player && reason != ReportReason.InappropriateName

    fun report(typed: String): Report {
        val note = typed.trim().take(NOTE_LIMIT).ifEmpty { null }
        return when (target) {
            is ReportTarget.Player ->
                if (takesGame && game != null) Report.Game(game, target.ref, reason, note) else Report.Player(target.ref, reason, note)
            is ReportTarget.Game -> Report.Game(target.ref, target.playerRef, reason, note)
            // The text of a tournament is its host's.
            is ReportTarget.Tournament ->
                Report.Player(target.hostRef, reason, ("Tournament “${target.name}”" + note?.let { ": $it" }.orEmpty()).take(NOTE_LIMIT))
            is ReportTarget.CoachAnswer -> Report.CoachAnswer(target.ref, reason, note)
            is ReportTarget.SharedPosition -> Report.SharedPosition(target.code, reason, note)
            is ReportTarget.Mistake -> Report.BankPosition(target.ref, reason, note, target.fen)
            is ReportTarget.Puzzle -> Report.Puzzle(target.id, reason, note, target.fen)
        }
    }

    data class Person(val username: String, val name: String)

    companion object {
        const val NOTE_LIMIT = 500

        /** The day of each game, and the time when there were more on that day. */
        fun gameLabels(games: List<HeadToHeadGame>, zone: ZoneId = ZoneId.systemDefault()): List<Pair<String, String>> {
            val days = games.map { ProfileText.day(it.playedAt, zone) }
            return games.zip(days) { game, day ->
                val time = if (days.count { it == day } > 1) ", ${ProfileText.time(game.playedAt, zone)}" else ""
                game.gameRef to "Your game of $day$time"
            }
        }

        fun problem(error: ApiError): String {
            if (error.code != ApiErrorCode.RATE_LIMITED) return "Couldn’t send the report. Try again."
            val seconds = error.retryAfterSeconds ?: return "Too many reports. Try again later."
            return "Too many reports. Try again in ${((seconds + 59) / 60).coerceAtLeast(1)} min."
        }

        private fun reasonsOf(target: ReportTarget): List<Pair<ReportReason, String>> = when (target) {
            is ReportTarget.Player -> listOf(
                ReportReason.Cheating to "Cheating",
                ReportReason.Abuse to "Abuse",
                ReportReason.InappropriateName to "Inappropriate name or picture",
                ReportReason.Other to "Other",
            )
            is ReportTarget.Game -> listOf(
                ReportReason.Cheating to "Cheating", ReportReason.Abuse to "Abuse", ReportReason.Other to "Other",
            )
            is ReportTarget.Tournament -> listOf(
                ReportReason.InappropriateName to "Inappropriate name or text",
                ReportReason.Abuse to "Abuse",
                ReportReason.Other to "Other",
            )
            is ReportTarget.CoachAnswer -> listOf(
                ReportReason.Offensive to "Offensive or harmful",
                ReportReason.Wrong to "Wrong about the chess",
                ReportReason.Other to "Other",
            )
            is ReportTarget.SharedPosition -> listOf(
                ReportReason.InappropriateName to "Inappropriate name or note",
                ReportReason.Abuse to "Abuse",
                ReportReason.Other to "Other",
            )
            is ReportTarget.Mistake, is ReportTarget.Puzzle -> listOf(
                ReportReason.WrongSolution to "The solution is wrong",
                ReportReason.BetterMove to "There is a better move",
                ReportReason.IllegalMove to "A move is illegal",
                ReportReason.TextWrong to "The explanation is wrong",
                ReportReason.Other to "Something else",
            )
        }
    }
}
