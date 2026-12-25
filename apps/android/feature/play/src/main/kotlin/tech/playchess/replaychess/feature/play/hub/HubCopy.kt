package tech.playchess.replaychess.feature.play.hub

import kotlin.math.abs
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.model.PlayHub
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.feature.play.support.START_FEN
import tech.playchess.replaychess.feature.play.support.pool
import tech.playchess.replaychess.feature.play.support.previewSide
import tech.playchess.replaychess.feature.play.support.secondsText
import tech.playchess.replaychess.feature.play.support.side
import tech.playchess.replaychess.feature.play.support.sideToMove
import tech.playchess.replaychess.feature.play.support.toMove

/** The words of the Play hub (docs/native/analysis/10, appendix B.1). */
internal object HubCopy {
    fun button(tab: PlayTab): String = when (tab) {
        PlayTab.Legend -> "Play This Position"
        PlayTab.Bot -> "Play the Bot"
        PlayTab.Friend -> "Create Challenge Link"
        PlayTab.Online -> "Find Opponent"
    }

    fun creating(tab: PlayTab): String = if (tab == PlayTab.Friend) "Creating link…" else "Creating game…"

    fun note(tab: PlayTab, practice: Boolean, clock: ClockPreset, color: ColorChoice): String = when (tab) {
        PlayTab.Legend ->
            if (practice) PRACTICE_NOTE else "vs Engine at your level · you can also queue online from the Online tab."
        PlayTab.Bot -> "Unlimited bot games. Unrated, but the coach still reviews them."
        PlayTab.Friend -> "Your friend picks up the link; no account needed to view."
        PlayTab.Online -> "Rated · ${clock.pool} pool · you play ${color.side?.label?.lowercase() ?: "a random colour"}"
    }

    const val PRACTICE_NOTE = "Legend practice: study the position, then play it at its own clock."
    const val PICK_POSITION = "Pick a position from the list to play it."
    const val OFFLINE = "Needs a connection"
    const val LIVE_GAME_FIRST = "Finish your current game first."
    const val ONLINE_PAUSED = "Online games are paused for maintenance."
    const val OWN_CLOCK = "This position is played at its own clock."

    /** One clear line for somebody without a membership (ruling R22). */
    const val DEVICE_GAME = "This game stays on this device. It isn’t saved to your account and gets no review."
    const val DEVICE_GAME_OPEN = "You have an unfinished bot game on this device."
    const val DEVICE_GAME_FAILED = "The game couldn’t be saved on this device. Check your free storage and try again."

    fun liveEngine(opponent: String?): String =
        "You’re still in a ${opponent?.let { "game against $it" } ?: "live game"}: its clock keeps running."

    fun liveGame(opponent: String?): String = "You have a game in progress${opponent?.let { " vs $it" }.orEmpty()}."

    fun createError(error: ApiError): String = "Failed to create game. " + when {
        error.code == ApiErrorCode.TIMEOUT -> "The server didn’t answer in time. Try again."
        error.isConnectionProblem -> "Check your connection and try again."
        error.status >= SERVER_ERROR -> "The server had a problem. Try again."
        else -> "Try again."
    }

    private const val SERVER_ERROR = 500

    const val GONE = "That position is no longer available."
    const val DAILY_CAP = "You’ve created a lot of links today. Try again tomorrow."

    fun rateLimited(seconds: Int): String = "Too many new games. Try again in ${secondsText(seconds)}."

    /** "A membership lets you …" */
    fun membership(tab: PlayTab): String = when (tab) {
        PlayTab.Legend -> "play the positions of the legends, with the coach’s review after each game"
        PlayTab.Bot -> "play"
        PlayTab.Friend -> "play your friends with a link"
        PlayTab.Online -> "play people near your rating"
    }

    const val SEARCH = "Search legends…"
    const val SEARCH_HINT = "Try a player, an event or a year."

    fun searchEmpty(query: String): String = "No legends match “${query.trim()}”"

    const val NO_POSITIONS_TITLE = "No Legend Positions Yet"
    const val NO_POSITIONS = "Legend positions appear here once they are published."

    const val FRIEND_HINT = "You get a link and a QR code. The game starts when your friend opens it."
    const val FRIEND_CASUAL = "Casual: shared and legend positions are never rated"

    fun opponentHint(name: String): String = "Send this link to @$name. Anyone with the link can accept."

    const val ONLINE_LEGEND_HINT = "Both players get the same famous position and a 30 s look before the first move."
    const val ONLINE_START_ONLY = "Everyone starts from the standard position for now."

    fun strengthCaption(strength: Int, rating: Int?): String {
        val isClose = rating != null && abs(strength - rating) <= CLOSE
        return bot(strength).ability + if (isClose) " Close to your rating." else ""
    }

    private const val CLOSE = 200

    /** The bot's name, as on the web, what it says, and how it plays. */
    data class Bot(val name: String, val quote: String, val ability: String)

    fun bot(strength: Int): Bot = when {
        strength <= 400 -> Bot("New bot", "“I’m still learning how the knight moves.”", "Learning the moves. Leaves pieces hanging.")
        strength <= 800 ->
            Bot("Casual bot", "“I like simple plans. Watch your loose pieces.”", "Knows the basics, misses two-move tactics.")
        strength <= 1200 ->
            Bot("Club bot", "“I know my tactics. I get nervous when you attack.”", "Knows tactics, slips under pressure.")
        strength <= 1600 ->
            Bot("Strong club bot", "“Leave a piece hanging and I’ll take it.”", "Solid club player. Punishes loose pieces.")
        else -> Bot("Expert bot", "“Bring your best preparation.”", "Strong. Plays near engine level in sharp positions.")
    }

    /** [initial]: one letter or "?". */
    data class Opponent(val initial: String, val name: String, val note: String) {
        /** For a player bar. */
        val player: RcPlayer get() = RcPlayer(name, style = RcAvatarStyle.Ink, initials = initial)
    }

    /** [legendOpponent]: whose side the engine takes; null when the colour is random. */
    fun opponent(selection: HubSelection, legendOpponent: String?, rating: Int?): Opponent = when (selection.tab) {
        PlayTab.Legend -> Opponent("E", "Engine", legendOpponent?.let { "plays $it’s side" } ?: "plays the other side")
        PlayTab.Bot -> bot(selection.strength).let { Opponent("B", it.name, it.quote) }
        PlayTab.Friend -> Opponent("?", selection.opponent?.let { "@$it" } ?: "Your friend", "joins from your link")
        PlayTab.Online -> Opponent("?", "Opponent", "about your rating" + rating?.let { " · ${it - 100}–${it + 100}" }.orEmpty())
    }
}

/** The board of the hub: the position the game will start from. [label] is for TalkBack. */
internal data class HubPreview(val fen: String, val name: String, val note: String, val label: String) {
    fun board(color: ColorChoice): BoardModel = BoardModel(fen, orientation = color.previewSide)

    companion object {
        val START = HubPreview(START_FEN, "Standard start position", sideToMove(START_FEN).toMove, "Start position. Preview.")

        fun of(selection: HubSelection, hub: PlayHub?, opening: OpeningDetail?): HubPreview {
            val legend = selection.position?.let { HubPreview(it.fen, it.name, it.sub, "${it.name}, ${it.sub}. Preview.") }
            return when (selection.tab) {
                PlayTab.Legend -> legend
                PlayTab.Bot -> opening?.let {
                    val note = listOf(it.line, sideToMove(it.fen).toMove).filter(String::isNotEmpty).joinToString(" · ")
                    HubPreview(it.fen, it.name, note, "${it.name}. Preview.")
                }
                PlayTab.Friend -> legend.takeIf { selection.friendStart == FriendStart.Legend }
                PlayTab.Online -> hub?.pod?.takeIf { selection.onlineStart == OnlineStart.Legend }
                    ?.let { HubPreview(it.fen, it.name, it.sub, "${it.name}, ${it.sub}. Preview.") }
            } ?: START
        }
    }
}
