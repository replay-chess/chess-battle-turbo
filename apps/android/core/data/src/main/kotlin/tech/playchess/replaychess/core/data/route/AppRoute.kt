package tech.playchess.replaychess.core.data.route

import kotlinx.serialization.Serializable

/**
 * Every place in the app. Features open each other only through these values and the
 * [Navigator][tech.playchess.replaychess.core.data.nav.Navigator].
 *
 * A route holds only what a link could hold: references, slugs and choices, never loaded data. It is serialised with the
 * back stack, so give a new field a default value.
 *
 * Adding a route: declare it here, give it its [tab], [chrome] and [webPath] (the `when`s do not compile without), teach
 * [RouteParser] its address, add both to `RouteParserTest`, and register its screen in the feature's `FeatureScreens`.
 */
@Serializable
sealed interface AppRoute {

    // Home

    @Serializable
    data object Home : AppRoute

    /** `/coach`: the general coach thread, not about one game. */
    @Serializable
    data class Coach(val question: String? = null, val source: String? = null) : AppRoute

    @Serializable
    data class Search(val query: String? = null) : AppRoute

    // Play

    @Serializable
    data class Play(val setup: PlaySetup = PlaySetup()) : AppRoute

    /** Matchmaking. */
    @Serializable
    data class Queue(
        val clock: ClockPreset,
        val color: ColorChoice? = null,
        val start: OnlineStart? = null,
        val rated: Boolean? = null,
    ) : AppRoute

    /** A friend challenge as its creator sees it. The screen moves anyone else to [ChallengeInvite]. */
    @Serializable
    data class ChallengeShare(val code: String) : AppRoute

    /** A friend challenge as the invited player sees it. Also works signed out. */
    @Serializable
    data class ChallengeInvite(val code: String) : AppRoute

    /** Creates a legend practice game, then replaces itself with [Game]. */
    @Serializable
    data class LegendGame(
        val positionSlug: String,
        val entry: LegendEntry = LegendEntry.PlayHub,
        val color: ColorChoice? = null,
    ) : AppRoute

    /** A game of any kind: bot, live, spectated or finished. */
    @Serializable
    data class Game(val ref: String) : AppRoute

    /** `/s/{code}`. Also works signed out. */
    @Serializable
    data class SharedPosition(val code: String) : AppRoute

    @Serializable
    data class Tournaments(
        val tab: TournamentListTab? = null,
        val selected: String? = null,
        /** Slug of a tournament that was just cancelled: shows a notice. */
        val cancelled: String? = null,
    ) : AppRoute

    /** Lobby or live arena. */
    @Serializable
    data class Tournament(val slug: String, val view: ArenaView? = null) : AppRoute

    @Serializable
    data class TournamentJoin(
        val slug: String,
        val inviteCode: String? = null,
        val inviter: String? = null,
        /** Set when the player comes back from sign-in or a trial that started on this card. */
        val autoJoin: Boolean = false,
    ) : AppRoute

    /** An invite code whose tournament is not known yet: resolves to [TournamentJoin]. */
    @Serializable
    data class TournamentInvite(val code: String, val inviter: String? = null) : AppRoute

    @Serializable
    data class TournamentResults(val slug: String, val inviteCode: String? = null) : AppRoute

    // Train

    @Serializable
    data object Train : AppRoute

    @Serializable
    data class MistakeBank(
        val view: BankView? = null,
        val filter: BankFilter = BankFilter(),
        val selected: String? = null,
    ) : AppRoute

    /** The runner. Opening it creates a session unless [start] is [SessionStart.Resume]. */
    @Serializable
    data class TrainSession(val start: SessionStart) : AppRoute

    @Serializable
    data class SessionSummary(
        val ref: String,
        /** Attempts graded on this device, 0 to 40: shown until the server has them. */
        val gradedHere: Int? = null,
    ) : AppRoute

    @Serializable
    data class WeaknessProfile(
        val tab: WeaknessTab? = null,
        /** Slug of the pattern whose drill sheet is open. */
        val drill: String? = null,
        val source: String? = null,
    ) : AppRoute

    // Learn

    @Serializable
    data class Learn(val section: LearnSection = LearnSection.Legends()) : AppRoute

    /** [slug] can be an old catalogue reference ([WebRef.isRef]): find it by the card's `ref`. */
    @Serializable
    data class Legend(val slug: String) : AppRoute

    @Serializable
    data class LegendPosition(val slug: String) : AppRoute

    /** [slug] can be an old catalogue reference ([WebRef.isRef]). */
    @Serializable
    data class Opening(val slug: String) : AppRoute

    @Serializable
    data class OpeningDrill(val slug: String) : AppRoute

    @Serializable
    data class Lesson(val slug: String, val source: LessonSource? = null) : AppRoute

    // Review

    @Serializable
    data class Games(val filter: GamesFilter = GamesFilter()) : AppRoute

    @Serializable
    data class Review(
        val ref: String,
        val ply: Int? = null,
        /** Index of a key moment. */
        val moment: Int? = null,
        val tab: ReviewTab? = null,
        val source: String? = null,
    ) : AppRoute

    @Serializable
    data class ReviewComplete(val ref: String) : AppRoute

    @Serializable
    data class ReviewShare(val ref: String) : AppRoute

    /** A review that somebody shared, `/r/{code}`. It needs no account. */
    @Serializable
    data class SharedReview(val code: String) : AppRoute

    @Serializable
    data class LegendCompare(val ref: String, val tab: CompareTab? = null, val ply: Int? = null) : AppRoute

    /** The coach thread of one game. [ply]: the coach discusses the position before this ply. */
    @Serializable
    data class ReviewCoach(
        val ref: String,
        val ply: Int? = null,
        val explain: Boolean = false,
        val question: String? = null,
        val source: String? = null,
    ) : AppRoute

    @Serializable
    data class Practice(val start: PracticeStart, val source: String? = null) : AppRoute

    // Profile, settings, membership

    /** The signed-in user's own profile. */
    @Serializable
    data class Profile(val tab: ProfileTab? = null, val pool: RatingPool? = null) : AppRoute

    @Serializable
    data class Player(val username: String, val tab: ProfileTab? = null, val pool: RatingPool? = null) : AppRoute

    /** An old `/profile/{ref}` link: resolves to [Player] or [Profile]. */
    @Serializable
    data class PlayerByRef(val ref: String) : AppRoute

    @Serializable
    data object ProfileEdit : AppRoute

    /** The report sheet of every feature: `present` it. Signed out it shows the address to write to. */
    @Serializable
    data class Report(val target: ReportTarget) : AppRoute

    @Serializable
    data object Settings : AppRoute

    @Serializable
    data class SettingsDetail(val section: SettingsSection) : AppRoute

    @Serializable
    data object BlockedPlayers : AppRoute

    /** The sheet with the choice about analytics. The app shell draws it. */
    @Serializable
    data object PrivacyChoices : AppRoute

    /** The sheet behind the avatar. */
    @Serializable
    data object AccountMenu : AppRoute

    // The app itself. The shell draws these

    /** A link of ours that leads nowhere. [path]: what it asked for. */
    @Serializable
    data class NotFound(val path: String) : AppRoute

    /** The sheet behind the "Offline" chip: what works without a connection. */
    @Serializable
    data object Offline : AppRoute

    /**
     * The app's own question before the system asks whether it may show notifications. `present` it wherever [entry] says: the
     * shell leaves it out when the person has answered already or was asked not long ago.
     */
    @Serializable
    data class NotificationPrompt(val entry: NotificationEntry) : AppRoute

    @Serializable
    data class Paywall(
        val reason: PaywallReason = PaywallReason.Required,
        /** The web path to continue with after a purchase. */
        val returnTo: String? = null,
    ) : AppRoute

    // Sign-in and onboarding

    /** [returnTo]: the web path to open after signing in. */
    @Serializable
    data class SignIn(val returnTo: String? = null) : AppRoute

    @Serializable
    data class SignUp(val returnTo: String? = null) : AppRoute

    @Serializable
    data object ResetPassword : AppRoute

    /** [step] null: the resolver decides (`11` section 3.2). */
    @Serializable
    data class Onboarding(val step: OnboardingStep? = null) : AppRoute

    // Help and legal

    /** [anchor]: a topic id or an answer id. */
    @Serializable
    data class Help(val anchor: String? = null) : AppRoute

    @Serializable
    data class Contact(val topic: ContactTopic? = null, val reference: String? = null) : AppRoute

    /** What the move grades mean and where they come from. */
    @Serializable
    data object HowWeGrade : AppRoute

    @Serializable
    data class Legal(val document: LegalDocument) : AppRoute
}
