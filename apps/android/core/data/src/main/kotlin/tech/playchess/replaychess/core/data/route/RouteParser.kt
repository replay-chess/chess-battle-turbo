package tech.playchess.replaychess.core.data.route

import tech.playchess.replaychess.core.data.model.wireKeyOf

/** Where a link leads. */
sealed interface LinkTarget {
    /** A screen of the app. */
    data class Screen(val route: AppRoute) : LinkTarget

    /**
     * A page of our own site without a screen, such as a press text. The phone's browser shows it, never a window of the app:
     * our site has prices (ruling R28).
     */
    data class SitePage(val url: String) : LinkTarget

    /** Something that must leave the app: another site, a mail address, or a page of ours that needs the real browser. */
    data class External(val url: String) : LinkTarget
}

/**
 * Web paths, universal links, push payloads and `replaychess://` links to [AppRoute].
 *
 * Specs: `01` section 6.3, `07` section 14, `08` section 1.4, `09` section 9, `10` sections 2.7 and 11, `11` section 1. A bad
 * parameter is dropped and the screen still opens. A path that belongs to the app and leads nowhere is [AppRoute.NotFound]; every
 * other page of our site is a [LinkTarget.SitePage].
 *
 * @param siteOrigin the web origin of this build, such as `https://www.playchess.tech`
 * @param hosts every host that counts as our site
 */
class RouteParser(siteOrigin: String, hosts: Set<String> = PRODUCTION_HOSTS) {
    private val origin = siteOrigin.trimEnd('/')
    private val ownHosts = hosts.map(String::lowercase).toSet() + hostOf(origin).lowercase()

    /** Null when [link] is empty or uses a scheme that is not a link (`javascript:`, `intent:`, `file:`). */
    fun parse(link: String): LinkTarget? {
        val raw = link.trim()
        if (raw.isEmpty() || raw.any { it.isISOControl() }) return null
        if (raw.startsWith("/") && !raw.startsWith("//")) return onSite(raw)
        val scheme = raw.substringBefore(':', "").lowercase()
        val rest = raw.substringAfter(':', "")
        return when (scheme) {
            "https", "http" -> {
                if (!rest.startsWith("//")) return null
                val authority = rest.drop(2).takeWhile { it !in "/?#" }
                val host = authority.substringAfterLast('@').substringBefore(':').lowercase()
                when {
                    host.isEmpty() -> null
                    // "https://playchess.tech@evil.example" is not our site, and neither is a port or a user name on it.
                    host in ownHosts && authority.lowercase() == hostAndPort(host) ->
                        onSite(rest.drop(2 + authority.length).ifEmpty { "/" })
                    else -> LinkTarget.External(raw)
                }
            }
            APP_SCHEME, APP_ID_SCHEME -> onSite("/" + rest.trimStart('/'))
            "mailto" -> LinkTarget.External(raw)
            else -> null
        }
    }

    /** The screen of [link], or null when it is not a screen. */
    fun route(link: String): AppRoute? = (parse(link) as? LinkTarget.Screen)?.route

    /** The full address of a path of our site. */
    fun url(path: String): String = origin + path

    private fun hostAndPort(host: String): String =
        if (host == hostOf(origin).lowercase()) origin.substringAfter("//").lowercase() else host

    private fun onSite(pathAndQuery: String): LinkTarget {
        val address = WebAddress.parse(pathAndQuery)
        val first = address.segments.firstOrNull()
        if (first in BROWSER_ONLY) return LinkTarget.External(origin + address)
        screen(address)?.let { return LinkTarget.Screen(it) }
        // Such a link opens the app wherever it is tapped, so the browser would only send it back.
        val isOurs = first != null && (first in FAMILIES || first.startsWith("@"))
        return if (isOurs) LinkTarget.Screen(AppRoute.NotFound(address.path.take(MAX_PATH))) else LinkTarget.SitePage(origin + address)
    }

    private fun screen(at: WebAddress): AppRoute? {
        val s = at.segments
        val second = s.getOrNull(1)
        return when (s.firstOrNull()) {
            null -> AppRoute.Home
            "home" -> AppRoute.Home.takeIf { s.size == 1 }
            "coach" -> AppRoute.Coach(question = question(at), source = source(at)).takeIf { s.size == 1 }
            "search" -> AppRoute.Search(at["q"]?.take(MAX_SEARCH)).takeIf { s.size == 1 }

            "play" -> play(at)
            "queue" -> (queue(at) ?: AppRoute.Play(PlaySetup(tab = PlayTab.Online))).takeIf { s.size == 1 }
            "challenge" -> AppRoute.Play(playSetup(at).copy(tab = PlayTab.Friend)).takeIf { s.size == 2 && second == "new" }
            "join" -> only(s, 2) { WebRef.inviteCode(it)?.let(AppRoute::ChallengeInvite) }
            "s" -> only(s, 2) { WebRef.shareCode(it)?.let(AppRoute::SharedPosition) }
            "game" -> only(s, 2) { ref -> AppRoute.Game(ref).takeIf { WebRef.isRef(ref) } }
            "tournaments" -> tournaments(at)
            "t" -> tournament(at)
            "join-tournament" -> only(s, 2) { code ->
                WebRef.inviteCode(code)?.let { AppRoute.TournamentInvite(it, inviter(at)) }
            }

            "train" -> train(at)

            "legends" -> legends(at)
            "openings" -> openings(at)
            "learn" -> learn(at)

            "games" -> AppRoute.Games(gamesFilter(at)).takeIf { s.size == 1 }
            "review" -> review(at)
            "r" -> only(s, 2) { WebRef.shareCode(it)?.let(AppRoute::SharedReview) }
            "analysis" -> only(s, 2) { ref -> AppRoute.Review(ref).takeIf { WebRef.isRef(ref) } }
            "practice" -> practice(at).takeIf { s.size == 1 }

            "profile" -> when {
                s.size == 1 -> AppRoute.Profile(tab = wireKeyOf(at["tab"]), pool = wireKeyOf(at["pool"]))
                s.size == 2 && second == "edit" -> AppRoute.ProfileEdit
                s.size == 2 && WebRef.isRef(s[1]) -> AppRoute.PlayerByRef(s[1])
                else -> null
            }
            "u", "p" -> only(s, 2) { player(at, it) }
            "settings" -> when (s.size) {
                1 -> AppRoute.Settings
                2 -> wireKeyOf<SettingsSection>(second)?.let(AppRoute::SettingsDetail)
                else -> null
            }
            "membership" -> AppRoute.SettingsDetail(SettingsSection.Membership).takeIf { s.size == 1 }
            "pricing" -> AppRoute.Paywall(reason = PaywallReason.of(at["reason"]), returnTo = returnTo(at)).takeIf { s.size == 1 }

            "onboarding" -> when (s.size) {
                1 -> AppRoute.Onboarding()
                2 -> wireKeyOf<OnboardingStep>(second)?.let(AppRoute::Onboarding)
                else -> null
            }
            "sign-in" -> AppRoute.SignIn(returnTo(at))
            "sign-up" -> AppRoute.SignUp(returnTo(at))
            "reset-password" -> AppRoute.ResetPassword.takeIf { s.size == 1 }

            "help" -> AppRoute.Help(at.fragment?.takeIf(WebRef::isSlug)).takeIf { s.size == 1 }
            "contact" -> AppRoute.Contact(topic = wireKeyOf(at["topic"]), reference = at["ref"]?.take(MAX_REFERENCE)).takeIf { s.size == 1 }
            "how-we-grade" -> AppRoute.HowWeGrade.takeIf { s.size == 1 }
            "privacy", "terms", "cookies", "licenses" ->
                wireKeyOf<LegalDocument>(s[0])?.let(AppRoute::Legal)?.takeIf { s.size == 1 }

            else -> if (s.size == 1 && s[0].startsWith("@")) player(at, s[0].drop(1)) else null
        }
    }

    private inline fun only(segments: List<String>, size: Int, make: (String) -> AppRoute?): AppRoute? =
        if (segments.size == size) make(segments.last()) else null

    private fun play(at: WebAddress): AppRoute? {
        val s = at.segments
        return when {
            s.size == 1 -> AppRoute.Play(playSetup(at))
            s.size == 2 && s[1] == "online" -> queue(at) ?: AppRoute.Play(PlaySetup(tab = PlayTab.Online))
            s.size == 3 && s[1] == "friend" -> WebRef.inviteCode(s[2])?.let(AppRoute::ChallengeShare)
            s.size == 3 && s[1] == "legend" && WebRef.isSlug(s[2]) -> AppRoute.LegendGame(
                positionSlug = s[2],
                entry = wireKeyOf<LegendEntry>(at["entry"]) ?: LegendEntry.PlayHub,
                color = when (at["color"]) {
                    "w" -> ColorChoice.White
                    "b" -> ColorChoice.Black
                    else -> null
                },
            )
            else -> null
        }
    }

    private fun queue(at: WebAddress): AppRoute.Queue? {
        val clock = ClockPreset.parse(at["tc"]) ?: return null
        return AppRoute.Queue(clock, wireKeyOf(at["color"]), wireKeyOf(at["pos"]), at.flag("rated"))
    }

    private fun playSetup(at: WebAddress): PlaySetup {
        val opponent = at["opponent"]?.trim()?.removePrefix("@")?.takeIf(OPPONENT::matches)?.lowercase()
        return PlaySetup(
            tab = wireKeyOf<PlayTab>(at["tab"]) ?: PlayTab.Friend.takeIf { opponent != null },
            position = at["position"]?.takeIf(WebRef::isSlug),
            clock = ClockPreset.parse(at["tc"]),
            color = wireKeyOf(at["color"]),
            botStrength = at.int("strength")?.takeIf { it in BOT_STRENGTHS },
            friendStart = wireKeyOf(at["from"]),
            rated = at.flag("rated"),
            onlineStart = wireKeyOf(at["pos"]),
            opponent = opponent,
            opening = at["opening"]?.takeIf(WebRef::isRef),
            source = at["src"]?.takeIf { it == "home" || it == "game_over" },
        )
    }

    private fun tournaments(at: WebAddress): AppRoute? = when (at.segments.size) {
        1 -> AppRoute.Tournaments(
            tab = wireKeyOf(at["tab"]),
            selected = at["t"]?.takeIf(WebRef::isSlug),
            cancelled = at["cancelled"]?.takeIf(WebRef::isSlug),
        )
        2 -> at.segments[1].takeIf(WebRef::isSlug)?.let { AppRoute.Tournament(it) }
        else -> null
    }

    private fun tournament(at: WebAddress): AppRoute? {
        val slug = at.segments.getOrNull(1)?.takeIf(WebRef::isSlug) ?: return null
        val code = at["c"]?.let(WebRef::inviteCode)
        return when {
            at.segments.size == 2 -> AppRoute.Tournament(slug, wireKeyOf(at["view"]))
            at.segments.size != 3 -> null
            at.segments[2] == "join" -> AppRoute.TournamentJoin(slug, code, inviter(at), at["autojoin"] == "1")
            at.segments[2] == "results" -> AppRoute.TournamentResults(slug, code)
            else -> null
        }
    }

    private fun train(at: WebAddress): AppRoute? {
        val s = at.segments
        return when {
            s.size == 1 -> AppRoute.Train
            s.size == 2 && s[1] == "bank" -> AppRoute.MistakeBank(
                view = wireKeyOf(at["view"]),
                filter = bankFilter(at),
                selected = at["sel"]?.takeIf(WebRef::isCardRef),
            )
            s.size == 3 && s[1] == "bank" && s[2] == "session" -> AppRoute.TrainSession(resume(at) ?: bankSession(at))
            s.size == 2 && s[1] == "puzzles" -> AppRoute.TrainSession(resume(at) ?: puzzles(at))
            s.size == 2 && s[1] == "weakness" -> AppRoute.WeaknessProfile(tab = wireKeyOf(at["tab"]), source = source(at))
            s.size == 3 && s[1] == "weakness" && WebRef.isSlug(s[2].lowercase()) ->
                AppRoute.WeaknessProfile(drill = s[2], source = source(at))
            s.size >= 3 && s[1] == "session" && WebRef.isRef(s[2]) -> when {
                s.size == 3 -> AppRoute.TrainSession(SessionStart.Resume(s[2]))
                s.size == 4 && s[3] == "summary" -> AppRoute.SessionSummary(s[2], at.int("n")?.takeIf { it in 0..40 })
                else -> null
            }
            else -> null
        }
    }

    private fun resume(at: WebAddress): SessionStart? = at["s"]?.takeIf(WebRef::isRef)?.let(SessionStart::Resume)

    /** `apps/web/features/train/session-spec.ts`, same order of precedence. */
    private fun bankSession(at: WebAddress): SessionStart {
        fun from(fallback: SessionSource) = wireKeyOf<SessionSource>(at["from"]) ?: fallback
        if (at["plan"] == "1") return SessionStart.Daily()
        at["card"]?.takeIf(WebRef::isCardRef)?.let { return SessionStart.Cards(listOf(it), from(SessionSource.SolveOne)) }
        val cards = at.list("cards").filter(WebRef::isCardRef)
        if (cards.isNotEmpty()) return SessionStart.Cards(cards.take(MAX_CARDS), from(SessionSource.Bank))
        at["game"]?.takeIf(WebRef::isRef)?.let { return SessionStart.Game(it, from(SessionSource.ReviewComplete)) }
        val filter = bankFilter(at)
        val practice = at["practice"] == "1"
        return SessionStart.Bank(filter, practice, from(if (practice || !filter.isEmpty) SessionSource.Bank else SessionSource.Hub))
    }

    private fun puzzles(at: WebAddress): SessionStart = SessionStart.Puzzles(
        theme = at["theme"]?.takeIf(WebRef::isTheme),
        count = at.int("n")?.takeIf { it in 1..10 },
        pickTheme = at["pick"] == "1",
        source = wireKeyOf<SessionSource>(at["source"]) ?: SessionSource.Nav,
    )

    private fun bankFilter(at: WebAddress) = BankFilter(
        theme = at["theme"]?.takeIf(WebRef::isTheme),
        phase = wireKeyOf(at["phase"]),
        source = wireKeyOf(at["source"]),
    )

    private fun legends(at: WebAddress): AppRoute? {
        val s = at.segments
        return when {
            s.size == 1 -> AppRoute.Learn(LearnSection.Legends(at["q"]?.take(MAX_SEARCH), wireKeyOf(at["era"])))
            s[1] == "positions" -> when {
                s.size == 2 -> AppRoute.Learn(
                    LearnSection.Positions(at["p"]?.takeIf(WebRef::isSlug), at.list("t").filter(WebRef::isTheme)),
                )
                s.size == 3 && WebRef.isSlug(s[2]) -> AppRoute.LegendPosition(s[2])
                else -> null
            }
            s.size == 2 && WebRef.isSlug(s[1]) -> AppRoute.Legend(s[1])
            else -> null
        }
    }

    private fun openings(at: WebAddress): AppRoute? {
        val s = at.segments
        return when {
            s.size == 1 -> AppRoute.Learn(LearnSection.Openings(query = at["q"]?.take(MAX_SEARCH)))
            s.size == 3 && s[1] == "eco" -> s[2].lowercase().singleOrNull()?.takeIf { it in 'a'..'e' }
                ?.let { AppRoute.Learn(LearnSection.Openings(eco = it, query = at["q"]?.take(MAX_SEARCH))) }
            s.size == 2 && WebRef.isSlug(s[1]) -> AppRoute.Opening(s[1])
            else -> null
        }
    }

    private fun learn(at: WebAddress): AppRoute? {
        val s = at.segments
        return when {
            s.size == 1 -> AppRoute.Learn()
            s.size == 2 && s[1] == "legends" -> AppRoute.Learn(LearnSection.LegendsGuide)
            s.size == 2 && s[1] == "openings" -> AppRoute.Learn(LearnSection.OpeningsGuide)
            s.size == 4 && s[1] == "openings" && s[2] == "drill" && WebRef.isSlug(s[3]) -> AppRoute.OpeningDrill(s[3])
            // `/complete` opens the player, which shows the finished run when there is one.
            s.size in 3..4 && s[1] == "lessons" && WebRef.isSlug(s[2]) && (s.size == 3 || s[3] == "complete") ->
                AppRoute.Lesson(s[2], wireKeyOf(at["from"]))
            else -> null
        }
    }

    private fun gamesFilter(at: WebAddress) = GamesFilter(
        query = at["q"]?.trim()?.take(MAX_GAMES_SEARCH)?.takeIf(String::isNotEmpty),
        results = at.list("result").map(String::lowercase).let { on -> GameResultFilter.entries.filter { it.key in on } },
        speeds = at.list("tc").map(String::lowercase).let { on -> SpeedFilter.entries.filter { it.key in on } },
        withMoments = at["moments"]?.lowercase() in TRUTHY,
        source = wireKeyOf(at["source"]),
        tournament = at["tournament"]?.lowercase()?.takeIf(WebRef::isSlug),
    )

    private fun review(at: WebAddress): AppRoute? {
        val s = at.segments
        val ref = s.getOrNull(1)?.takeIf(WebRef::isRef) ?: return null
        val ply = at.int("ply")?.takeIf { it in -1..MAX_PLY }
        if (s.size == 2) {
            return AppRoute.Review(ref, ply, at.int("m")?.takeIf { it in 0..MAX_MOMENT }, wireKeyOf(at["tab"]), source(at))
        }
        if (s.size != 3) return null
        return when (s[2]) {
            "complete" -> AppRoute.ReviewComplete(ref)
            "share" -> AppRoute.ReviewShare(ref)
            "legend" -> AppRoute.LegendCompare(ref, wireKeyOf(at["tab"]), ply)
            "coach" -> AppRoute.ReviewCoach(ref, ply?.coerceAtLeast(0), at["explain"] == "1", question(at), source(at))
            else -> null
        }
    }

    private fun practice(at: WebAddress): AppRoute? {
        val game = at["game"]?.takeIf(WebRef::isRef)
        val position = at["position"]?.takeIf(WebRef::isRef)
        val fen = at["fen"]?.trim()?.takeIf { it.length <= MAX_FEN && it.count { c -> c == '/' } == 7 }
        val start = when {
            game != null -> PracticeStart.Game(game, at.int("ply")?.coerceIn(0, MAX_PLY) ?: 0)
            position != null -> PracticeStart.Position(position)
            fen != null -> PracticeStart.Fen(fen)
            else -> return null
        }
        return AppRoute.Practice(start, source(at))
    }

    private fun player(at: WebAddress, name: String): AppRoute? =
        AppRoute.Player(name, wireKeyOf(at["tab"]), wireKeyOf(at["pool"])).takeIf { WebRef.isUsername(name) }

    private fun question(at: WebAddress) = at["q"]?.trim()?.take(MAX_QUESTION)

    private fun source(at: WebAddress) = at["from"]?.takeIf(SOURCE::matches)

    private fun inviter(at: WebAddress) = at["i"]?.takeIf { it.length <= MAX_INVITER }

    /** Only a path of our own site: a link cannot send someone elsewhere after sign-in. */
    private fun returnTo(at: WebAddress): String? =
        (at["returnTo"] ?: at["redirect_url"])
            ?.let { raw -> if (raw.startsWith("$origin/")) raw.removePrefix(origin) else raw }
            ?.takeIf { it.startsWith("/") && !it.startsWith("//") && '\\' !in it }

    companion object {
        const val APP_SCHEME = "replaychess"

        /** The second scheme of the app (ruling R23): the application id. */
        const val APP_ID_SCHEME = "tech.playchess.app"
        val PRODUCTION_HOSTS = setOf("www.playchess.tech", "playchess.tech")
        val BOT_STRENGTHS = setOf(400, 800, 1200, 1600, 2000)

        /** Paths of our site that need the real browser: signed-in web pages, downloads and checkout. */
        private val BROWSER_ONLY = setOf("api", "admin", "checkout", "email", "sso-callback", "sign-out", ".well-known")

        /** First parts of the paths that Android hands to the app (`APP_LINK_PATHS` of `apps/web/lib/native/association.ts`). */
        private val FAMILIES = setOf(
            "play", "queue", "challenge", "join", "s", "game", "tournaments", "t", "join-tournament", "review", "train", "games",
            "settings", "onboarding", "home", "coach", "practice", "learn", "legends", "openings", "analysis", "u", "p", "profile",
            "r",
        )
        private val TRUTHY = setOf("true", "1", "yes", "on", "y", "enabled")
        private val OPPONENT = Regex("[A-Za-z0-9_]{3,20}")
        private val SOURCE = Regex("[a-z_]{1,24}")
        private const val MAX_PATH = 200
        private const val MAX_CARDS = 20
        private const val MAX_PLY = 1200
        private const val MAX_MOMENT = 40
        private const val MAX_FEN = 100
        private const val MAX_QUESTION = 500
        private const val MAX_SEARCH = 64
        private const val MAX_GAMES_SEARCH = 40
        private const val MAX_REFERENCE = 128
        private const val MAX_INVITER = 64

        private fun hostOf(origin: String) = origin.substringAfter("//").substringBefore('/').substringBefore(':')
    }
}
