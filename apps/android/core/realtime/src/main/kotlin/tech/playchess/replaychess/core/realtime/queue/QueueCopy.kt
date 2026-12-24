package tech.playchess.replaychess.core.realtime.queue

import tech.playchess.replaychess.core.chess.rules.RatingPool
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.ChallengePosition
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice

/**
 * The words of the queue and match-found screens (boards V3Queue, V3NoOpponent, V3MatchFound; port of `QUEUE_COPY`). Where the
 * web speaks of a browser tab, the app speaks of a device.
 */
object QueueCopy {
    const val CANCEL = "Cancel Search"
    const val BACK_TO_PLAY = "Back to Play"
    const val TRY_AGAIN = "Try Again"
    const val RETURN_TO_GAME = "Return to Game"
    const val SEARCH_HERE = "Search Here Instead"
    const val PLAY_BOT = "Play Against Bot"
    const val GO_TO_BOARD = "Go to the Board"
    const val CONNECTING = "Connecting"
    const val SEARCHING = "Searching"
    const val FINDING = "Finding an Opponent"
    const val STUDY_NOTE = "Study the position while you wait. You’ll get another 30 s once you’re matched."
    const val RESTARTING = "Server update · rejoining in a few seconds"
    const val CANCELLING_EYEBROW = "Cancelling…"
    const val CANCELLING_TITLE = "Leaving the Queue"
    const val ERROR_EYEBROW = "Error"
    const val ERROR_TITLE = "Couldn’t Join Matchmaking"
    const val ERROR_BODY = "The game server didn’t answer. No game was started."
    const val IN_GAME_TITLE = "You Have a Game in Progress"
    const val IN_GAME_BODY = "Finish that game first. You can search again once it ends."
    const val MOVED_TITLE = "Searching on Another Device"
    const val MOVED_BODY = "You started a search on another device. Only one device can search at a time."
    const val BOT_FAILED_TITLE = "Couldn’t Start the Bot Game"
    const val BOT_FAILED_BODY = "Couldn’t start the bot game. No game was started."
    const val OFFLINE_EYEBROW = "Offline"
    const val OFFLINE_TITLE = "You’re Offline"
    const val OFFLINE_BODY = "Matchmaking needs a connection. We’ll rejoin the queue when you’re back."
    const val TIMEOUT_TITLE = "No Opponent Found"
    const val CREATING_EYEBROW = "Creating game…"
    const val CREATING_TITLE = "Setting Up the Engine"
    const val OPPONENT = "Opponent"
    const val OPPONENT_SEARCHING = "Searching"
    const val OPPONENT_NOBODY = "Nobody found"
    const val MATCH_EYEBROW = "Match Found"
    const val MERGED_NOTE = "Matched on your opponent’s time control"
    const val PAIR_CAP_NOTE = "Casual: you’ve played 3 rated games with them today."
    const val STUDY_STARTS_IN = "Study Phase Starts In"
    const val GAME_STARTS_IN = "Game Starts In"
    const val OPENS_ITSELF = "Opens the board by itself a second after the countdown."
    const val STARTING = "Starting"
    const val READY_START = "White moves first. Clocks start once both sides have moved."
    const val STANDARD_START = "Standard start"

    fun joining(pool: TimeClass): String = "Joining the ${poolLabel(pool)} pool…"

    /** [seconds]: [QueueModel.heldSeconds]. */
    fun held(seconds: Int?): String = "The only player waiting is the one you just played. You can be paired with them again " + when {
        seconds == null -> "soon, or with anyone new who joins."
        seconds > 0 -> "in about $seconds s, or with anyone new who joins."
        else -> "now."
    }

    fun widened(plusMinus: Int, merged: Boolean, pool: TimeClass): String =
        "Still looking. We widened the range to ±$plusMinus so you get a game sooner." +
            if (merged) " Other ${poolLabel(pool)} time controls can match you now." else ""

    /** [left] from [clockText]. */
    fun rateLimited(left: String): String = "You aborted several games. You can queue again in $left."

    fun timeoutEyebrow(searchedMillis: Long): String = "Searched for ${clockText(searchedMillis)}"

    fun timeoutBody(pool: TimeClass, clock: ClockPreset, merged: Boolean): String {
        val queue = if (merged) poolLabel(pool) else "${poolLabel(pool)} ${clock.key}"
        return "Nobody near your rating is queuing for $queue right now. Play the same position against the engine, or try again."
    }

    fun readyStudy(seconds: Int): String = "$seconds s to study. Clocks start once both sides have moved."

    fun errorTitle(error: QueueError?): String = when (error?.kind) {
        QueueErrorKind.InGame -> IN_GAME_TITLE
        QueueErrorKind.Moved -> MOVED_TITLE
        QueueErrorKind.BotFailed -> BOT_FAILED_TITLE
        else -> ERROR_TITLE
    }

    /** "Blitz" */
    fun poolLabel(pool: TimeClass): String = when (pool) {
        TimeClass.Bullet -> RatingPool.BULLET.label
        TimeClass.Blitz -> RatingPool.BLITZ.label
        else -> RatingPool.RAPID.label
    }

    /** "Blitz 5+3 · rated" */
    fun clockLine(clock: ClockPreset, rated: Boolean = true): String =
        "${poolLabel(clock.ratingPool)} ${clock.key} · ${if (rated) "rated" else "casual"}"

    /** "0:07", "12:05"; never below zero. */
    fun clockText(millis: Long): String {
        val seconds = maxOf(0, Math.floorDiv(millis, 1_000L))
        return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
    }

    /** The clock before the game: "5:00". */
    fun startClock(clock: ClockPreset): String = clockText(clock.initialSeconds * 1_000L)

    /** "1084–1284 · ±100" */
    fun range(range: QueueRange): String = "${range.min}–${range.max} · ±${range.plusMinus}"

    /** The row "Position": "Paris Opera, 1858". */
    fun position(preview: ChallengePosition?): String {
        if (preview == null) return STANDARD_START
        val name = preview.event?.takeIf(String::isNotEmpty) ?: preview.name
        return if (preview.year == null) name else "$name, ${preview.year}"
    }

    /** "Paris Opera, 1858 · White to move after 9…b5" */
    fun positionDetail(preview: ChallengePosition): String {
        val where = listOfNotNull(preview.event?.takeIf(String::isNotEmpty), preview.year?.toString()).joinToString(", ")
        val after = preview.after?.let { " $it" }.orEmpty()
        return "${if (where.isEmpty()) "" else "$where · "}${preview.sideToMove.label} to move$after"
    }

    /** What TalkBack says about the board. */
    fun boardLabel(preview: ChallengePosition?, waiting: Boolean): String {
        val base = if (preview == null) {
            "Standard start position."
        } else {
            val parts = listOfNotNull(preview.name, preview.year?.toString(), preview.after)
            "${parts.joinToString(", ")}. ${preview.sideToMove.label} to move."
        }
        return if (waiting) "$base Waiting for an opponent." else base
    }

    fun colorWish(color: ColorChoice): String = when (color) {
        ColorChoice.White -> "You play ${Side.WHITE.label}"
        ColorChoice.Black -> "You play ${Side.BLACK.label}"
        ColorChoice.Random -> "Colour picked at the match"
    }

    /** The row "Time": "Blitz 5+3 · rated", or "Blitz · 5+3 or similar" when other clocks can match. */
    fun timeRow(model: QueueModel, search: QueueSearch): String =
        if (model.state == QueueState.Widened && model.widened?.merged == true) {
            "${poolLabel(model.pool(search))} · ${search.clock.key} or similar"
        } else {
            clockLine(search.clock)
        }

    /** What TalkBack says when the state changes. It never counts seconds. */
    fun announcement(model: QueueModel, search: QueueSearch): String = when (model.state) {
        QueueState.Initializing -> joining(model.pool(search))
        QueueState.Searching -> model.held?.let { held(it.seconds) } ?: FINDING
        QueueState.Widened -> model.held?.let { held(it.seconds) }
            ?: widened(model.widened?.range?.plusMinus ?: 200, model.widened?.merged == true, model.pool(search))
        QueueState.Cancelling -> CANCELLING_TITLE
        QueueState.Error -> errorTitle(model.error)
        QueueState.Offline -> OFFLINE_TITLE
        QueueState.Timeout -> TIMEOUT_TITLE
        QueueState.Creating -> CREATING_TITLE
        QueueState.Matched -> model.match?.let { match ->
            val seconds = ceilSeconds(match.total)
            val what = if ((model.join?.ticket?.studySeconds ?: 0) > 0) "Study phase" else "The game"
            "Match found. $what starts in $seconds second${if (seconds == 1) "" else "s"}."
        }.orEmpty()
    }

    /** "after 9…b5", in the middle of a sentence. */
    private val ChallengePosition.after: String?
        get() = afterLabel?.takeIf(String::isNotEmpty)?.replaceFirstChar(Char::lowercaseChar)
}
