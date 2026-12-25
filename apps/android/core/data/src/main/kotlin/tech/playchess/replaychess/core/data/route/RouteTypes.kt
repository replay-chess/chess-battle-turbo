package tech.playchess.replaychess.core.data.route

import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.data.model.WireKey
import tech.playchess.replaychess.core.data.model.wireKeyOf

/** The five tabs, in order (ruling R7). Profile and Settings open from the avatar in the top bar. */
enum class AppTab(val key: String) {
    Home("home"),
    Play("play"),
    Train("train"),
    Learn("learn"),
    Review("review"),
    ;

    /** What the tab shows before anything is pushed on it. */
    val root: AppRoute
        get() = when (this) {
            Home -> AppRoute.Home
            Play -> AppRoute.Play()
            Train -> AppRoute.Train
            Learn -> AppRoute.Learn()
            Review -> AppRoute.Games()
        }
}

// Play

@Serializable
enum class PlayTab(override val key: String) : WireKey { Legend("legend"), Bot("bot"), Friend("friend"), Online("online") }

/** The nine clocks of the app. [key] is what links and the API use. */
@Serializable
enum class ClockPreset(override val key: String, val initialSeconds: Int, val incrementSeconds: Int) : WireKey {
    Bullet1("1+0", 60, 0),
    Bullet2Plus1("2+1", 120, 1),
    Blitz3("3+0", 180, 0),
    Blitz3Plus2("3+2", 180, 2),
    Blitz5("5+0", 300, 0),
    Blitz5Plus3("5+3", 300, 3),
    Rapid10("10+0", 600, 0),
    Rapid15Plus10("15+10", 900, 10),
    Rapid30("30+0", 1800, 0),
    ;

    companion object {
        /** Takes "5+3" and also "5 3", which is what a hand-typed `?tc=5+3` decodes to. */
        fun parse(raw: String?): ClockPreset? = wireKeyOf<ClockPreset>(raw?.trim()?.replace(Regex("\\s+"), "+"))
    }
}

@Serializable
enum class ColorChoice(override val key: String) : WireKey { White("white"), Random("random"), Black("black") }

/** Where a friend game starts. */
@Serializable
enum class FriendStart(override val key: String) : WireKey { Start("start"), Legend("legend") }

/** Where an online game starts. */
@Serializable
enum class OnlineStart(override val key: String) : WireKey { Legend("legend"), Start("start") }

/** The Play hub's link parameters (`10` section 2.7). Null means: use the member's last choice, then the default. */
@Serializable
data class PlaySetup(
    val tab: PlayTab? = null,
    /** Slug of a legend position. */
    val position: String? = null,
    val clock: ClockPreset? = null,
    val color: ColorChoice? = null,
    /** One of 400, 800, 1200, 1600, 2000. */
    val botStrength: Int? = null,
    val friendStart: FriendStart? = null,
    val rated: Boolean? = null,
    val onlineStart: OnlineStart? = null,
    /** A username without "@", lower case. */
    val opponent: String? = null,
    /** Reference of an opening from the catalogue: a bot game that starts from it. */
    val opening: String? = null,
    /** Analytics: `home` or `game_over`. */
    val source: String? = null,
)

/** Where a legend practice game was started from (`entry` of `POST /api/games`). */
@Serializable
enum class LegendEntry(override val key: String) : WireKey {
    Catalogue("catalogue"),
    Detail("detail"),
    Legend("legend"),
    Next("next"),
    Home("home"),
    Onboarding("onboarding"),
    Lesson("lesson"),
    PlayHub("playhub"),
}

@Serializable
enum class TournamentListTab(override val key: String) : WireKey { Live("live"), Upcoming("upcoming"), Finished("finished") }

@Serializable
enum class ArenaView(override val key: String) : WireKey { Standings("standings"), Board("board") }

// Train

@Serializable
enum class BankView(override val key: String) : WireKey { Due("due"), All("all") }

@Serializable
enum class GamePhase(override val key: String) : WireKey { Opening("opening"), Middlegame("middlegame"), Endgame("endgame") }

@Serializable
enum class BankSource(override val key: String) : WireKey { Own("own"), Missed("missed") }

@Serializable
data class BankFilter(
    val theme: String? = null,
    val phase: GamePhase? = null,
    val source: BankSource? = null,
) {
    val isEmpty: Boolean get() = theme == null && phase == null && source == null
}

/** `source` of `POST /api/train/sessions`. */
@Serializable
enum class SessionSource(override val key: String) : WireKey {
    Hub("hub"),
    Plan("plan"),
    Bank("bank"),
    ReviewComplete("review_complete"),
    Summary("summary"),
    Nav("nav"),
    SolveOne("solve_one"),
    Home("home"),
    Picker("picker"),
    DeepLink("deeplink"),
    Weakness("weakness"),
}

/**
 * What the training runner opens (`07` section 6.1). Everything except [Resume] creates a session on the server when the
 * runner appears, so never build or preload one of these ahead of time.
 */
@Serializable
sealed interface SessionStart {
    @Serializable
    data class Resume(val sessionRef: String) : SessionStart

    /** Today's plan. */
    @Serializable
    data class Daily(val source: SessionSource = SessionSource.Plan) : SessionStart

    /** Due cards, or up to 20 cards of [filter]. [practice]: no effect on the schedule. */
    @Serializable
    data class Bank(
        val filter: BankFilter = BankFilter(),
        val practice: Boolean = false,
        val source: SessionSource = SessionSource.Hub,
    ) : SessionStart

    /** Exactly these cards, 1 to 20. */
    @Serializable
    data class Cards(val cardRefs: List<String>, val source: SessionSource = SessionSource.Bank) : SessionStart

    /** The cards of one reviewed game. */
    @Serializable
    data class Game(val gameRef: String, val source: SessionSource = SessionSource.ReviewComplete) : SessionStart

    /** [theme] null: the server picks the focus theme. [count] 1 to 10, null: an endless stream. */
    @Serializable
    data class Puzzles(
        val theme: String? = null,
        val count: Int? = null,
        /** Open the theme sheet first. */
        val pickTheme: Boolean = false,
        val source: SessionSource = SessionSource.Nav,
    ) : SessionStart

    /** A weakness drill. [pattern] is a taxonomy key such as `fork` or `rc:timePressure`. */
    @Serializable
    data class Weakness(val pattern: String, val size: Int, val mix: Boolean) : SessionStart

    /** Due opening lines. */
    @Serializable
    data class Openings(val source: SessionSource = SessionSource.Hub) : SessionStart

    /** "Start Again" from a finished session. */
    @Serializable
    data class Again(val fromSessionRef: String) : SessionStart
}

@Serializable
enum class WeaknessTab(override val key: String) : WireKey { Phase("phase"), Clock("clock"), Openings("open"), Strengths("str") }

// Learn

@Serializable
enum class LegendEra(override val key: String) : WireKey {
    Romantic("romantic"),
    Classical("classical"),
    Soviet("soviet"),
    Modern("modern"),
}

/** The row of root screens of the Learn tab (`09` section 5.0). */
@Serializable
sealed interface LearnSection {
    @Serializable
    data class Legends(val query: String? = null, val era: LegendEra? = null) : LearnSection

    @Serializable
    data class Positions(val selected: String? = null, val themes: List<String> = emptyList()) : LearnSection

    /** [eco]: a family letter, `a` to `e`. */
    @Serializable
    data class Openings(val eco: Char? = null, val query: String? = null) : LearnSection

    /** Guide: learning from legends. */
    @Serializable
    data object LegendsGuide : LearnSection

    /** Guide: openings. */
    @Serializable
    data object OpeningsGuide : LearnSection
}

@Serializable
enum class LessonSource(override val key: String) : WireKey {
    Legend("legend"),
    Guide("guide"),
    Train("train"),
    Plan("plan"),
    Home("home"),
    Summary("summary"),
    Bank("bank"),
    Weakness("weakness"),
}

// Review

@Serializable
enum class GameResultFilter(override val key: String) : WireKey { Win("win"), Loss("loss"), Draw("draw") }

@Serializable
enum class SpeedFilter(override val key: String) : WireKey {
    Bullet("bullet"),
    Blitz("blitz"),
    Rapid("rapid"),
    Classical("classical"),
}

@Serializable
enum class GameSource(override val key: String) : WireKey { Replay("replay"), ChessCom("chesscom"), Lichess("lichess") }

/** The games list (`08` section 12.2). Lists are in the order of their enum, so equal filters are equal values. */
@Serializable
data class GamesFilter(
    val query: String? = null,
    val results: List<GameResultFilter> = emptyList(),
    val speeds: List<SpeedFilter> = emptyList(),
    val withMoments: Boolean = false,
    val source: GameSource? = null,
    val tournament: String? = null,
)

@Serializable
enum class ReviewTab(override val key: String) : WireKey { Coach("coach"), Moves("moves") }

@Serializable
enum class CompareTab(override val key: String) : WireKey {
    Explanation("explanation"),
    YourMoves("your_moves"),
    LegendMoves("legend_moves"),
    Practice("practice"),
}

/** What a practice game against the engine starts from. */
@Serializable
sealed interface PracticeStart {
    @Serializable
    data class Game(val gameRef: String, val ply: Int) : PracticeStart

    @Serializable
    data class Position(val positionRef: String) : PracticeStart

    @Serializable
    data class Fen(val fen: String) : PracticeStart
}

// Profile, settings, account

@Serializable
enum class ProfileTab(override val key: String) : WireKey {
    Overview("overview"),
    Games("games"),
    Stats("stats"),
    Milestones("milestones"),
}

@Serializable
enum class RatingPool(override val key: String) : WireKey {
    Bullet("bullet"),
    Blitz("blitz"),
    Rapid("rapid"),
    Classical("classical"),
    Daily("daily"),
}

@Serializable
enum class SettingsSection(override val key: String) : WireKey {
    Board("board"),
    Pieces("pieces"),
    Sounds("sounds"),
    Training("training"),
    Appearance("appearance"),
    Notifications("notifications"),
    Account("account"),
    Connected("connected"),
    Membership("membership"),
}

/**
 * What the report sheet is about (ruling R35). The sheet asks for the reason and a note, and sends the report:
 *
 * ```
 * navigator.present(AppRoute.Report(ReportTarget.CoachAnswer(message.ref)))
 * ```
 */
@Serializable
sealed interface ReportTarget {
    /** [ref] is the reference of the person. With a [username] the sheet offers "Block" afterwards. */
    @Serializable
    data class Player(val ref: String, val name: String, val username: String? = null) : ReportTarget

    /** What a player did in one game. */
    @Serializable
    data class Game(val ref: String, val playerRef: String, val name: String, val username: String? = null) : ReportTarget

    /** A tournament made by a player: its host is reported, with the name of the tournament in the note. */
    @Serializable
    data class Tournament(val name: String, val hostRef: String, val hostName: String) : ReportTarget

    /** An answer of the coach, by the reference of the message. */
    @Serializable
    data class CoachAnswer(val ref: String) : ReportTarget

    /** A shared position, by its code. */
    @Serializable
    data class SharedPosition(val code: String) : ReportTarget

    /** A position of the Mistake Bank, by its `cardRef`. Members only. */
    @Serializable
    data class Mistake(val ref: String, val fen: String) : ReportTarget

    /** Members only. */
    @Serializable
    data class Puzzle(val id: String, val fen: String) : ReportTarget
}

@Serializable
enum class OnboardingStep(override val key: String) : WireKey {
    Welcome("welcome"),
    Link("link"),
    Confirm("confirm"),
    Level("level"),
    Goals("goals"),
    Plan("plan"),
    Activating("activating"),
    Done("done"),
}

/** Why the paywall opens: `details.reason` of a 402, or [Required] when no request was made. */
@Serializable
enum class PaywallReason(override val key: String) : WireKey {
    Required("required"),
    TrialAvailable("trial_available"),
    TrialUsed("trial_used"),
    Expired("expired"),
    PaymentFailed("payment_failed"),
    Paused("paused"),
    ;

    companion object {
        /** Reasons are open strings on the wire: an unknown one shows the general paywall. */
        fun of(raw: String?): PaywallReason = wireKeyOf<PaywallReason>(raw) ?: Required
    }
}

@Serializable
enum class ContactTopic(override val key: String) : WireKey {
    Billing("billing"),
    Importing("importing"),
    Coach("coach"),
    Bug("bug"),
    Other("other"),
}

/** Where the question about notifications comes up. */
@Serializable
enum class NotificationEntry(override val key: String) : WireKey {
    /** The person pressed a button for it, so it always comes. */
    Settings("settings"),

    /** After the first review that the person finished. */
    ReviewComplete("review_complete"),

    /** After the first mistakes went into the bank. */
    BankAdd("bank_add"),

    /** Somebody waits for a friend to accept a challenge. */
    Challenge("challenge"),
}

@Serializable
enum class LegalDocument(override val key: String) : WireKey {
    Privacy("privacy"),
    Terms("terms"),
    Cookies("cookies"),
    Licenses("licenses"),
}
