package tech.playchess.replaychess.feature.home

import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisProgress
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ContinueKind
import tech.playchess.replaychess.core.data.model.DayPart
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.HomeContinue
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.model.HomeGame
import tech.playchess.replaychess.core.data.model.HomeImport
import tech.playchess.replaychess.core.data.model.HomeState
import tech.playchess.replaychess.core.data.model.HomeWeek
import kotlin.math.roundToInt

/** The words of Home (07 section 3.3; `components/home/copy.ts` of the web). Days and times come ready-made from the server. */
internal object HomeText {
    fun greeting(home: HomeData): String {
        if (home.state == HomeState.NewUser) return "Welcome, ${home.greeting.name}."
        val part = when (home.greeting.part) {
            DayPart.Morning -> "Good morning"
            DayPart.Afternoon -> "Good afternoon"
            DayPart.Evening -> "Good evening"
        }
        return "$part, ${home.greeting.name}."
    }

    /** The pills under the greeting. */
    fun pills(home: HomeData): List<String> =
        if (home.state == HomeState.NewUser) emptyList()
        else listOfNotNull(home.stats.ratingLabel?.headline, "${count(home.stats.gamesThisWeek, "game")} this week")

    fun count(n: Int, noun: String): String = "$n $noun${if (n == 1) "" else "s"}"

    // Import

    fun importTitle(row: HomeImport): String = "Importing ${row.imported}${row.total?.let { " / $it" }.orEmpty()} games"

    fun importNote(row: HomeImport): String {
        val provider = if (row.provider == AccountProvider.Lichess) "Lichess" else "Chess.com"
        val seconds = row.etaSec ?: return provider
        val left = when {
            seconds < 60 -> "less than a minute left"
            seconds < 3_600 -> "about ${(seconds / 60.0).roundToInt()} min left"
            else -> "about ${(seconds / 3_600.0).roundToInt()} h left"
        }
        return "$provider · $left"
    }

    // Continue

    fun title(next: HomeContinue): String = if (next.kind == ContinueKind.Clean) "A Clean Game" else "Review With the Coach"

    fun button(next: HomeContinue): String = if (next.kind == ContinueKind.Clean) "Open Review" else "Start Review"

    /** "Two Knights Defence vs tal_fan_77 (1203). You lost on move 28. The coach found 3 moments; the first is on the board." */
    fun sentence(next: HomeContinue): String {
        val who = next.opponent + next.opponentRating?.let { " ($it)" }.orEmpty()
        val result = when (next.result) {
            GameResult.Win -> "You won on move ${next.endMove}."
            GameResult.Loss -> "You lost on move ${next.endMove}."
            GameResult.Draw -> "Drawn on move ${next.endMove}."
            GameResult.Unknown -> ""
        }
        return listOf("${next.openingName ?: "Your game"} vs $who.", result, finding(next)).filter(String::isNotEmpty).joinToString(" ")
    }

    private fun finding(next: HomeContinue): String = when (next.kind) {
        ContinueKind.Moments ->
            if (next.keyMomentCount == 1) "The coach found 1 moment; it is on the board."
            else "The coach found ${next.keyMomentCount} moments; the first is on the board."
        ContinueKind.Clean -> next.accuracy?.let { "Clean game · accuracy $it." } ?: "Clean game."
        ContinueKind.Analysing -> moves(next.analysis)?.let { (done, total) -> "Analysing · $done of $total moves." } ?: "Analysing · queued."
        ContinueKind.Unknown -> ""
    }

    /** Done and all, in whole moves instead of half-moves. Null while the game waits for its turn. */
    fun moves(analysis: AnalysisProgress): Pair<Int, Int>? =
        if (analysis.status == AnalysisStatus.Queued || analysis.total <= 0) null
        else maxOf(1, (analysis.done + 1) / 2) to (analysis.total + 1) / 2

    fun boardLabel(next: HomeContinue): String {
        val mover = " ${Fen.sideToMove(next.fen).label} to move."
        if (next.kind != ContinueKind.Moments) return "Your game vs ${next.opponent}, final position.$mover"
        return "Your game vs ${next.opponent}, before move ${Fen.fullmoveOf(next.fen)}.$mover"
    }

    // The bank

    fun bankLine(home: HomeData): String {
        val bank = home.bank
        if (home.state == HomeState.NewUser || bank.total == 0) return "Mistakes from your games land here as puzzles."
        if (bank.due == 0) return bank.nextBatch?.let { "Nothing due. Next batch ${it.whenLabel ?: "at ${it.atLabel}"}." } ?: "Nothing due."
        val theme = bank.topTheme
            ?: return if (bank.total == 1) "1 position in your bank." else "${bank.total} positions in your bank."
        return when (theme.source) {
            "phase" -> "${theme.n} of your ${bank.total} bank positions ${if (theme.n == 1) "is" else "are"} from the ${theme.label.lowercase()}."
            "weakness" -> "${theme.label} is your top weakness (${theme.n} in bank)."
            else -> "${theme.label} is your most common mistake (${theme.n} in bank)."
        }
    }

    enum class BankAction { HowItWorks, Review, Open }

    fun bankAction(home: HomeData): BankAction = when {
        home.state == HomeState.NewUser || home.bank.total == 0 -> BankAction.HowItWorks
        home.bank.due > 0 -> BankAction.Review
        else -> BankAction.Open
    }

    fun bankButton(home: HomeData): String = when (bankAction(home)) {
        BankAction.HowItWorks -> "How It Works"
        BankAction.Review -> "Review ${home.bank.due} · About ${maxOf(1, (0.75 * home.bank.due).roundToInt())} min"
        BankAction.Open -> "Open Mistake Bank"
    }

    // The week

    fun weekLine(week: HomeWeek): String =
        if (week.games == 0 && week.puzzles == 0) "No games yet" else "${count(week.games, "game")} · ${count(week.puzzles, "puzzle")}"

    fun weekNote(home: HomeData): String? =
        if (home.state == HomeState.NewUser) "Play once to start your streak."
        else home.stats.ratingLabel?.week?.let { if (it.endsWith(".")) it else "$it." }

    // Recent games

    fun result(result: GameResult): String = when (result) {
        GameResult.Win -> "Win"
        GameResult.Loss -> "Loss"
        GameResult.Draw -> "Draw"
        GameResult.Unknown -> "Game"
    }

    fun recentLine(game: HomeGame): String = listOfNotNull(game.chip, game.dateLabel.ifEmpty { null }).joinToString(" · ")
}
