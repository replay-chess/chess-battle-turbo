package tech.playchess.replaychess.feature.settings.support

import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade

/**
 * The words of the web's page (`apps/web/app/(marketing)/how-we-grade`). Their numbers are the constants of the grader
 * (`packages/chess-analysis`, `packages/chess-training`): a change there changes this.
 */
internal object GradingText {
    const val LABELS_INTRO =
        "Each move is graded by how much it changes your chance of winning (win%), from your side, before and after the move. Colour is " +
            "never the only signal: every badge carries a symbol."
    const val WIN_FORMULA = "win% = 50 + 50 × (2 / (1 + e^(−0.00368208 × centipawns)) − 1)"
    const val WIN_NOTE =
        "The engine’s score in centipawns, from your side, capped at ±1,000. A forced mate counts as 1,000. An equal position is 50%."
    const val MOVE_FORMULA = "move accuracy = 103.1668 × e^(−0.04354 × win% loss) − 3.1669 + 1"
    const val MOVE_NOTE =
        "In words: take e to the power of minus 0.04354 times the win% points the move lost, multiply by 103.1668, subtract 3.1669 and " +
            "add 1. A move that loses nothing scores 100; the score is kept between 0 and 100."
    const val GAME_ACCURACY =
        "Game accuracy averages two means of your move scores. One is weighted by how sharp each moment was: the spread of win% over a " +
            "window of 2 to 8 moves, about a tenth of the game. The other is a harmonic mean, so a single big error pulls the score down " +
            "more than many small ones."
    const val ENGINE =
        "Reviews are graded by Stockfish 18 on our server, 120,000 positions per move and 1,000,000 for key moments. Grading version 1, " +
            "last changed 11 November 2026."
    const val WEAKNESS_INTRO =
        "Your weakness profile names the mistake patterns that cost you the most points, measured against players at your rating, so " +
            "you train what actually loses you games."

    val labels: List<Pair<RcMoveGrade, String>> = listOf(
        RcMoveGrade.Brilliant to
            "A sound sacrifice that loses at most 2 win% points. Never given when you are already more than 3 pawns up, unless it " +
                "forces mate.",
        RcMoveGrade.Great to
            "The only move that keeps the result: the win, the draw or the hold. The next best move is at least 10 win% points worse.",
        RcMoveGrade.Best to "The engine’s top choice.",
        RcMoveGrade.Excellent to "Almost as good as best: loses at most 2 win% points.",
        RcMoveGrade.Good to "A solid move with a small loss, more than 2 and under 5 win% points.",
        RcMoveGrade.Book to "Known opening theory, from the ECO table, in the first 15 moves. Never generated.",
        RcMoveGrade.Forced to "The only legal move.",
        RcMoveGrade.Inaccuracy to "Loses 5 to 10 win% points.",
        RcMoveGrade.Mistake to "Loses 10 to 15 win% points.",
        RcMoveGrade.Miss to "Missed a win, or a tactic the opponent’s last move allowed.",
        RcMoveGrade.Blunder to "Loses 15 or more win% points, or the game.",
    )

    val failures = listOf(
        "Every finished game is analysed on our server, one position at a time, and the progress is saved as it goes. Moves that are " +
            "already graded stay on the review whatever happens next.",
        "Sometimes the engine stops: the server restarts, or a search takes too long. The review then says how far it got and offers " +
            "Retry Analysis. On its own, it tries again shortly afterwards.",
        "A retry continues from the last saved point, not from the first move.",
    )

    val coach = listOf(
        "Every sentence the coach writes is checked against the engine before you see it. A sentence that fails twice is dropped. You " +
            "see the engine’s line instead, with no Verified tag.",
        "If the coach is offline you’ll see the engine’s best line, marked as not verified.",
        "Moves in a verified answer are checked for legality in order, and every evaluation is within 0.3 pawns of the engine’s.",
    )

    val weakness: List<Pair<String, List<String>>> = listOf(
        "Which games count" to listOf(
            "Your rapid and blitz games from the last 6 months, up to the 300 newest, played against people (bot games are left out). " +
                "You can choose other speeds in Settings, Training.",
            "A profile needs 20 analysed games. From 5 games we show what we can see so far, marked Preliminary: under 20 games a " +
                "pattern can be chance.",
        ),
        "Rate per 100 moves" to listOf(
            "Every mistake, miss and blunder in those games is tagged with the patterns it shows (a missed fork, a loose piece, a " +
                "back-rank mate). The same tagger reads your games and the games we compare them with.",
            "For each pattern we count how often it happened per 100 of your moves, next to the same rate for players rated within 100 " +
                "points of you.",
            "The comparison comes from rated games of the Lichess open database, CC0, graded by the same engine and the same pattern " +
                "tagger as your games, in 100-point rating steps.",
        ),
        "What makes the list" to listOf(
            "A pattern is a weakness when it happened at least 5 times in at least 3 different games, over at least 200 of your moves, " +
                "at least 1.25 times as often as in your rating band, and by a margin that is not chance.",
            "Patterns rank by the win% they cost you per 100 moves beyond what players at your rating lose to them. When nothing stands " +
                "out against your band, we list the patterns you meet most often instead and say so.",
        ),
        "Trend and updates" to listOf(
            "The trend compares your last 30 days with the 60 days before them, once each period holds at least 300 of your moves.",
            "The profile is rebuilt a few minutes after new games are analysed. You can ask for a rebuild yourself once every 10 " +
                "minutes.",
        ),
        "Drills" to listOf(
            "A drill has 10 or 20 positions: 60% from your own games, the rest matched Lichess puzzles of the same pattern near your " +
                "puzzle rating.",
        ),
    )
}
