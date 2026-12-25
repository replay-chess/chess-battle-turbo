package tech.playchess.replaychess.feature.play.challenge

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.Challenge
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.feature.play.hub.HubCopy
import tech.playchess.replaychess.feature.play.support.isDailyLimit
import tech.playchess.replaychess.feature.play.support.side
import tech.playchess.replaychess.feature.play.support.toMove

/** The words of a friend challenge (docs/native/analysis/10, appendix B.3). */
internal object ChallengeCopy {
    /** "Blitz 5+3" */
    fun clock(challenge: Challenge): String {
        val pool = when (challenge.tc.group) {
            TimeClass.Bullet, TimeClass.Blitz, TimeClass.Rapid -> QueueCopy.poolLabel(challenge.tc.group)
            TimeClass.Classical -> "Classical"
            else -> ""
        }
        return "$pool ${challenge.tc.label.ifEmpty { challenge.tc.preset }}".trim()
    }

    /** "5 min + 3 s per move" */
    fun clockLong(challenge: Challenge): String = TimeControl(challenge.tc.initialSeconds, challenge.tc.incrementSeconds).longLabel

    /** "Friend game · Blitz 5+3 · rated · from the start" */
    fun overline(challenge: Challenge): String = listOf(
        "Friend game",
        clock(challenge),
        ratedWord(challenge),
        challenge.position?.let { "from ${it.name}" } ?: "from the start",
    ).joinToString(" · ")

    fun acceptOverline(challenge: Challenge): String = "Challenge · ${clock(challenge)} · ${ratedWord(challenge)}"

    private fun ratedWord(challenge: Challenge) = if (challenge.rated) "rated" else "casual"

    fun creatorSide(challenge: Challenge): Side? = challenge.creatorColor.side

    fun inviteeSide(challenge: Challenge): Side? = creatorSide(challenge)?.opposite

    fun side(side: Side?): String = side?.label ?: "Random"

    fun colourLine(challenge: Challenge): String =
        inviteeSide(challenge)?.let { "You play ${it.label}" } ?: "Random, decided when you accept"

    fun acceptBody(challenge: Challenge): String {
        val colour = inviteeSide(challenge)?.let { "You play ${it.label}." } ?: "Your colour is decided when you accept."
        val position = challenge.position ?: return "From the standard start. $colour"
        val place = listOfNotNull(position.event?.takeIf(String::isNotEmpty), position.year?.toString()).joinToString(" ")
        val from = if (place.isEmpty()) position.name else "${position.name}, $place"
        val study = if (challenge.studySeconds > 0) " ${challenge.studySeconds} s to study before the first move." else ""
        return "From $from. $colour$study"
    }

    fun challengesYou(challenge: Challenge): String = "${challenge.creator.displayName} challenges you"

    fun shareText(challenge: Challenge): String =
        "${challenge.creator.displayName} challenges you to a ${challenge.tc.label.ifEmpty { challenge.tc.preset }} game on ReplayChess"

    /** What TalkBack says about the board. */
    fun board(challenge: Challenge): String =
        challenge.position?.let { "${it.name}. ${it.sideToMove.toMove}." } ?: "Standard start position."

    // The sender's screen

    const val TITLE = "Challenge a Friend"
    const val WAITING_NOTE = "The board opens for both of you when they join."
    const val EXPIRED = "Challenge links last 24 hours. Nobody used this one."
    const val CANCELLED = "The link no longer works. Your friend will see “This Game Doesn’t Exist”."
    const val CREATE_FAILED = "Couldn’t create the challenge. Nothing was sent."

    const val TOO_MANY = "Too many links at once. Wait a minute and try again."
    const val TELL_ME = "Tell me when they join"

    fun createFailed(error: ApiError): String = when {
        error.isDailyLimit -> HubCopy.DAILY_CAP
        error.status == 429 -> TOO_MANY
        error.isConnectionProblem -> "Couldn’t create the challenge. Check your connection and try again."
        else -> CREATE_FAILED
    }

    fun sendTo(name: String): String = "Send this link to @$name"

    fun declined(name: String): String = "${name.ifEmpty { "Your friend" }} declined. The link still works for someone else."

    fun cancelFailed(error: ApiError): String = "Couldn’t cancel" + when {
        error.code == ApiErrorCode.TIMEOUT -> ": the server didn’t answer in time. The link still works; try again."
        error.isConnectionProblem -> ": you’re offline. The link still works; try again when you’re back online."
        error.status == 429 -> ": too many tries. Wait a moment and try again."
        error.status >= 500 -> ": the server had a problem. The link still works; try again."
        else -> ". The link still works; try again."
    }

    // The friend's screen

    const val PAIR_CAP = "Casual: you’ve played 3 rated games with them today."

    fun creatorBusy(name: String): String = "$name is in another game right now. Try again when it ends."

    fun signIn(name: String): String = "Sign In to Accept $name’s Challenge"
}
