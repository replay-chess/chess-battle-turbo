package tech.playchess.replaychess.feature.play.shared

import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.HubPosition
import tech.playchess.replaychess.core.data.model.NewChallenge
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.NewGameColor
import tech.playchess.replaychess.core.data.model.NewSharedPosition
import tech.playchess.replaychess.core.data.model.SharedPosition
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.feature.play.support.toMove

/** The words of a shared position (docs/native/analysis/10, appendix B.4). */
internal object SharedPositionCopy {
    const val UNTITLED = "A Shared Position"
    const val EXPLAIN = "Play it out from this exact position against a friend or the bot."
    const val GUEST = "Members play shared positions against a friend or the bot. Sign in to play this one."
    const val PURPOSE = "play this position against a friend or the bot"
    const val STOP_FAILED = "Couldn’t stop sharing. The link still works; try again."
    const val STOPPED = "Link stopped working."

    fun overline(position: SharedPosition, isOwner: Boolean): String {
        if (isOwner) return "Shared by you"
        val name = position.sharer?.displayName ?: "a ReplayChess player"
        if (position.title?.contains(name, ignoreCase = true) == true) return "Shared position"
        return "Shared position · from $name"
    }

    /** At most six: the side to move, where the game was played, the themes. */
    fun tags(position: SharedPosition): List<String> {
        val side = position.sideToMove.toMove
        val extra = position.subtitle.orEmpty().split(" · ").map(String::trim)
            .filter { it.isNotEmpty() && !it.equals(side, ignoreCase = true) }
            .joinToString(" · ")
        return (listOf(side, extra) + position.themes.map { it.replace(WORD_JOINTS, " ") }).filter(String::isNotEmpty).take(MOST_TAGS)
    }

    /** What TalkBack says about the board. */
    fun board(position: SharedPosition): String =
        listOfNotNull(position.title, position.subtitle, "${position.sideToMove.toMove}.").filter(String::isNotEmpty)
            .joinToString(". ").replace("..", ".")

    private const val MOST_TAGS = 6
    private val WORD_JOINTS = Regex("[-_]+")
}

private val SharedPosition.clock: ClockPreset?
    get() = ClockPreset.entries.firstOrNull {
        it.initialSeconds == defaultTc.initialSeconds && it.incrementSeconds == defaultTc.incrementSeconds
    }

/** Shared positions are never rated. */
internal fun SharedPosition.toChallenge(): NewChallenge = NewChallenge(
    startFrom = ChallengeStart.Shared,
    sharedCode = code.lowercase(),
    tc = (clock ?: ClockPreset.Rapid10).key,
    color = ColorChoice.Random,
    rated = false,
)

internal fun SharedPosition.toBotGame(): NewGame {
    val slug = positionSlug
    return NewGame(
        mode = GameMode.Bot,
        start = if (slug != null) GameStart.Position(slug) else GameStart.Shared(code.lowercase()),
        color = when {
            slug == null -> NewGameColor.Auto
            sideToMove == Side.WHITE -> NewGameColor.White
            else -> NewGameColor.Black
        },
        tc = defaultTc,
    )
}

/** What the share sheet shares: [source] without its note. */
internal data class PositionToShare(val source: NewSharedPosition, val fen: String, val side: Side, val title: String, val note: String) {
    companion object {
        fun of(position: HubPosition): PositionToShare = PositionToShare(
            NewSharedPosition(positionSlug = position.slug),
            position.fen,
            position.heroSide,
            position.name,
            listOf(position.sub, position.sideToMove.toMove).filter(String::isNotEmpty).joinToString(" · "),
        )
    }
}
