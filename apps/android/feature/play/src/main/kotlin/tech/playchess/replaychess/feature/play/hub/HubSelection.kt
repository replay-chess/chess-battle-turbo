package tech.playchess.replaychess.feature.play.hub

import java.text.Normalizer
import java.util.Locale
import kotlin.random.Random
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.HubPosition
import tech.playchess.replaychess.core.data.model.NewChallenge
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.PlayPreferences
import tech.playchess.replaychess.core.data.model.forNewGame
import tech.playchess.replaychess.core.data.model.wireKeyOf
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.realtime.queue.nearestBotStrength
import tech.playchess.replaychess.feature.play.support.choice
import tech.playchess.replaychess.feature.play.support.seconds
import tech.playchess.replaychess.feature.play.support.side

internal val PlayPreferences.tab: PlayTab? get() = wireKeyOf<PlayTab>(lastTab)
internal val PlayPreferences.clock: ClockPreset? get() = ClockPreset.parse(tc)

/**
 * The choices of the Play hub that win over the remembered ones: from the link, then every option the person changes here
 * (port of `apps/web/features/play/hub/hub-state.ts`).
 */
internal data class HubChoices(
    val tab: PlayTab? = null,
    val position: String? = null,
    val clock: ClockPreset? = null,
    /** Per tab: the colour of a link belongs to the tab the link opens. */
    val colors: Map<PlayTab, ColorChoice> = emptyMap(),
    val strength: Int? = null,
    val friendStart: FriendStart? = null,
    val friendRated: Boolean? = null,
    val onlineStart: OnlineStart? = null,
    /** A username, lower case. */
    val opponent: String? = null,
) {
    companion object {
        fun of(setup: PlaySetup, prefs: PlayPreferences): HubChoices {
            val tab = setup.tab ?: if (setup.opponent != null) PlayTab.Friend else if (setup.opening != null) PlayTab.Bot else null
            return HubChoices(
                tab = tab,
                position = setup.position,
                clock = setup.clock,
                colors = setup.color?.let { mapOf((tab ?: prefs.tab ?: HubSelection.DEFAULT_TAB) to it) }.orEmpty(),
                strength = setup.botStrength,
                friendStart = setup.friendStart,
                friendRated = setup.rated,
                onlineStart = setup.onlineStart,
                opponent = setup.opponent,
            )
        }
    }
}

/** What the server knows and the selection depends on. */
internal data class HubContext(
    val positions: List<HubPosition> = emptyList(),
    val hasPositionOfTheDay: Boolean = false,
    /** Null when the person has no Blitz rating yet. */
    val blitzRating: Int? = null,
    /** Somebody without a membership starts with what they can play. */
    val isMember: Boolean = true,
)

/** What the hub shows and what its button does: the choices, then the preferences, then the defaults. */
internal data class HubSelection(
    val tab: PlayTab,
    /** The chosen legend position; null when there is none. */
    val position: HubPosition?,
    val clock: ClockPreset,
    /** Of the current tab. */
    val color: ColorChoice,
    val strength: Int,
    val friendStart: FriendStart,
    val friendRated: Boolean,
    val onlineStart: OnlineStart,
    val opponent: String?,
) {
    /** A friend game from a legend position is rated only when the position is balanced. */
    fun canBeRated(ratedSlugs: List<String>): Boolean = friendStart == FriendStart.Start || position?.slug in ratedSlugs

    /** The clock on the screen: a practice position is played at its own. */
    fun shownClock(practice: Boolean): ClockPreset =
        (if (tab == PlayTab.Legend && practice) ClockPreset.parse(position?.tc) else null) ?: clock

    // What the button sends

    fun newChallenge(ratedSlugs: List<String>): NewChallenge {
        val slug = position?.slug.takeIf { friendStart == FriendStart.Legend }
        return NewChallenge(
            startFrom = if (slug == null) ChallengeStart.Start else ChallengeStart.Legend,
            positionSlug = slug,
            tc = clock.key,
            color = color,
            rated = friendRated && canBeRated(ratedSlugs),
        )
    }

    /** [openingRef]: "Play This Opening" starts the bot game from there. */
    fun newBotGame(openingRef: String?): NewGame = NewGame(
        mode = GameMode.Bot,
        start = openingRef?.let { GameStart.Opening(it) } ?: GameStart.Initial,
        color = color.forNewGame(),
        botElo = strength,
        tc = clock.seconds,
    )

    /** A legend position while legend practice is switched off. */
    val newPositionGame: NewGame?
        get() = position?.let {
            NewGame(mode = GameMode.Bot, start = GameStart.Position(it.slug), color = color.forNewGame(), tc = clock.seconds)
        }

    val queue: AppRoute.Queue get() = AppRoute.Queue(clock = clock, color = color, start = onlineStart)

    /** Which side the person gets in a game on the phone, where no server draws one. */
    fun drawnSide(random: Random = Random.Default): Side = color.side ?: if (random.nextBoolean()) Side.WHITE else Side.BLACK

    companion object {
        val DEFAULT_TAB = PlayTab.Online
        val DEFAULT_CLOCK = ClockPreset.Blitz5Plus3
        const val DEFAULT_STRENGTH = 1200

        fun of(choices: HubChoices, prefs: PlayPreferences, context: HubContext): HubSelection {
            val tab = choices.tab ?: if (context.isMember) prefs.tab ?: DEFAULT_TAB else PlayTab.Bot
            val position = context.positions.firstOrNull { it.slug == choices.position } ?: context.positions.firstOrNull()
            val friendStart = choices.friendStart ?: wireKeyOf<FriendStart>(prefs.friendStart)
            return HubSelection(
                tab = tab,
                position = position,
                clock = choices.clock ?: prefs.clock ?: DEFAULT_CLOCK,
                color = choices.colors[tab] ?: defaultColor(tab, prefs, position),
                strength = choices.strength ?: prefs.botStrength?.let(::nearestBotStrength)
                    ?: context.blitzRating?.let(::nearestBotStrength) ?: DEFAULT_STRENGTH,
                friendStart = if (friendStart == FriendStart.Legend && position != null) FriendStart.Legend else FriendStart.Start,
                friendRated = choices.friendRated ?: prefs.friendRated ?: true,
                onlineStart = if (context.hasPositionOfTheDay) {
                    choices.onlineStart ?: wireKeyOf<OnlineStart>(prefs.onlinePosition) ?: OnlineStart.Legend
                } else {
                    OnlineStart.Start
                },
                opponent = choices.opponent,
            )
        }

        /** Legend: the hero's side. Bot and Friend: White. Online: random. */
        private fun defaultColor(tab: PlayTab, prefs: PlayPreferences, position: HubPosition?): ColorChoice = when (tab) {
            PlayTab.Legend -> position?.heroSide?.choice ?: ColorChoice.White
            PlayTab.Bot -> wireKeyOf<ColorChoice>(prefs.colorBot) ?: ColorChoice.White
            PlayTab.Friend -> ColorChoice.White
            PlayTab.Online -> wireKeyOf<ColorChoice>(prefs.colorOnline) ?: ColorChoice.Random
        }
    }
}

/**
 * The search field of the Legend tab: every word must begin some word of the players, the event, the year or the themes. Case
 * and accents do not matter; one letter finds everything.
 */
internal object LegendSearch {
    fun filter(positions: List<HubPosition>, query: String): List<HubPosition> {
        val wanted = words(query)
        if (query.trim().length < LEAST || wanted.isEmpty()) return positions
        return positions.filter { position ->
            val found = words(
                (listOf(position.name, position.white, position.black, position.event.orEmpty(), position.year?.toString().orEmpty()) + position.themes)
                    .joinToString(" "),
            )
            wanted.all { word -> found.any { it.startsWith(word) } }
        }
    }

    private fun words(text: String): List<String> = Normalizer.normalize(text, Normalizer.Form.NFD)
        .replace(ACCENTS, "")
        .lowercase(Locale.ROOT)
        .split(BETWEEN_WORDS)
        .filter(String::isNotEmpty)

    private const val LEAST = 2
    private val ACCENTS = Regex("\\p{Mn}+")
    private val BETWEEN_WORDS = Regex("[^\\p{L}\\p{N}]+")
}
