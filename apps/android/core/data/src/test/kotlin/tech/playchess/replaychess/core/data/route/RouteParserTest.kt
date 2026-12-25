package tech.playchess.replaychess.core.data.route

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val REF = "cmdh0abcdefghijklmnopqrst"
private const val REF2 = "cmdh0zyxwvutsrqponmlkjihg"
private const val DEV = "https://replay-chess-dev-replaychess007-1069.vercel.app"

class RouteParserTest {
    private val parser = RouteParser(DEV)

    private fun screen(link: String) = parser.route(link)

    private fun check(vararg cases: Pair<String, AppRoute>) {
        for ((link, route) in cases) assertEquals(link, LinkTarget.Screen(route), parser.parse(link))
    }

    // One test per family of paths

    @Test
    fun home() = check(
        "/" to AppRoute.Home,
        "/home" to AppRoute.Home,
        "/home/" to AppRoute.Home,
        "/home?utm_source=mail#top" to AppRoute.Home,
    )

    @Test
    fun `general coach`() = check(
        "/coach" to AppRoute.Coach(),
        "/coach?q=Why%20not%20Qxd5%3F&from=palette" to AppRoute.Coach("Why not Qxd5?", "palette"),
    )

    @Test
    fun `play hub`() = check(
        "/play" to AppRoute.Play(),
        "/play?tab=bot&strength=1600&color=black" to
            AppRoute.Play(PlaySetup(tab = PlayTab.Bot, botStrength = 1600, color = ColorChoice.Black)),
        "/play?tab=legend&position=opera-game-1858&src=home" to
            AppRoute.Play(PlaySetup(tab = PlayTab.Legend, position = "opera-game-1858", source = "home")),
        "/play?tab=online&tc=5%2B3&pos=start&rated=0" to AppRoute.Play(
            PlaySetup(tab = PlayTab.Online, clock = ClockPreset.Blitz5Plus3, onlineStart = OnlineStart.Start, rated = false),
        ),
        "/play?tab=friend&from=legend&rated=1" to
            AppRoute.Play(PlaySetup(tab = PlayTab.Friend, friendStart = FriendStart.Legend, rated = true)),
        "/play?tab=bot&opening=$REF" to AppRoute.Play(PlaySetup(tab = PlayTab.Bot, opening = REF)),
    )

    @Test
    fun `a clock with a bare plus is understood`() {
        assertEquals(ClockPreset.Blitz5Plus3, (screen("/play?tc=5+3") as AppRoute.Play).setup.clock)
        ClockPreset.entries.forEach { assertEquals(it, ClockPreset.parse(it.key)) }
    }

    @Test
    fun `an opponent opens the friend tab`() = check(
        "/play?opponent=%40KnightOwl_88" to AppRoute.Play(PlaySetup(tab = PlayTab.Friend, opponent = "knightowl_88")),
    )

    @Test
    fun `bad values of the hub are dropped one by one`() = check(
        "/play?tab=chat&tc=7%2B7&color=red&strength=999&from=x&rated=yes&pos=y&opponent=a!&position=Bad_Slug&src=spam&opening=1" to
            AppRoute.Play(),
        "/play?tab=nope&strength=800" to AppRoute.Play(PlaySetup(botStrength = 800)),
    )

    @Test
    fun matchmaking() = check(
        "/play/online?tc=3%2B2&rated=1&pos=legend&color=random" to
            AppRoute.Queue(ClockPreset.Blitz3Plus2, ColorChoice.Random, OnlineStart.Legend, true),
        "/queue?tc=3+2" to AppRoute.Queue(ClockPreset.Blitz3Plus2),
        "/play/online" to AppRoute.Play(PlaySetup(tab = PlayTab.Online)),
        "/queue?tc=99" to AppRoute.Play(PlaySetup(tab = PlayTab.Online)),
    )

    @Test
    fun challenges() = check(
        "/play/friend/8KQ2XM7P" to AppRoute.ChallengeShare("8KQ2XM7P"),
        "/join/8kq2-xm7p" to AppRoute.ChallengeInvite("8KQ2XM7P"),
        "/challenge/new?opponent=tal_fan&tc=10%2B0" to
            AppRoute.Play(PlaySetup(tab = PlayTab.Friend, opponent = "tal_fan", clock = ClockPreset.Rapid10)),
    )

    @Test
    fun `legend practice`() = check(
        "/play/legend/opera-game" to AppRoute.LegendGame("opera-game", LegendEntry.PlayHub),
        "/play/legend/opera-game?entry=lesson&color=b" to
            AppRoute.LegendGame("opera-game", LegendEntry.Lesson, ColorChoice.Black),
    )

    @Test
    fun games() = check("/game/$REF" to AppRoute.Game(REF))

    @Test
    fun `shared positions keep the lower case of their code`() = check("/s/8KQ2xm7p" to AppRoute.SharedPosition("8kq2xm7p"))

    @Test
    fun tournaments() = check(
        "/tournaments" to AppRoute.Tournaments(),
        "/tournaments?tab=upcoming&t=friday-arena&cancelled=old-arena" to
            AppRoute.Tournaments(TournamentListTab.Upcoming, "friday-arena", "old-arena"),
        "/tournaments/friday-arena" to AppRoute.Tournament("friday-arena"),
        "/t/friday-arena?view=board" to AppRoute.Tournament("friday-arena", ArenaView.Board),
        "/t/friday-arena?c=8kq2xm7p" to AppRoute.Tournament("friday-arena", inviteCode = "8KQ2XM7P"),
        "/t/friday-arena/join?c=8kq2xm7p&i=ab.123456&autojoin=1" to
            AppRoute.TournamentJoin("friday-arena", "8KQ2XM7P", "ab.123456", autoJoin = true),
        "/t/friday-arena/join" to AppRoute.TournamentJoin("friday-arena"),
        "/t/friday-arena/results" to AppRoute.TournamentResults("friday-arena"),
        "/join-tournament/8KQ2XM7P?i=ab.123456" to AppRoute.TournamentInvite("8KQ2XM7P", "ab.123456"),
    )

    @Test
    fun `train hub and mistake bank`() = check(
        "/train" to AppRoute.Train,
        "/train/bank" to AppRoute.MistakeBank(),
        "/train/bank?view=due&theme=rc%3AtimePressure&phase=endgame&source=missed&sel=m_ab12" to AppRoute.MistakeBank(
            BankView.Due,
            BankFilter("rc:timePressure", GamePhase.Endgame, BankSource.Missed),
            "m_ab12",
        ),
        "/train/bank?view=x&theme=a%20b&phase=q" to AppRoute.MistakeBank(),
    )

    @Test
    fun `training sessions`() = check(
        "/train/bank/session" to AppRoute.TrainSession(SessionStart.Bank()),
        "/train/bank/session?s=$REF&plan=1" to AppRoute.TrainSession(SessionStart.Resume(REF)),
        "/train/bank/session?plan=1" to AppRoute.TrainSession(SessionStart.Daily()),
        "/train/bank/session?card=m_1a" to
            AppRoute.TrainSession(SessionStart.Cards(listOf("m_1a"), SessionSource.SolveOne)),
        "/train/bank/session?cards=m_1,bad!,p_2,m_1" to
            AppRoute.TrainSession(SessionStart.Cards(listOf("m_1", "p_2"), SessionSource.Bank)),
        "/train/bank/session?game=$REF" to AppRoute.TrainSession(SessionStart.Game(REF)),
        "/train/bank/session?theme=fork&practice=1" to
            AppRoute.TrainSession(SessionStart.Bank(BankFilter("fork"), practice = true, source = SessionSource.Bank)),
        "/train/bank/session?from=home" to AppRoute.TrainSession(SessionStart.Bank(source = SessionSource.Home)),
        "/train/puzzles" to AppRoute.TrainSession(SessionStart.Puzzles()),
        "/train/puzzles?theme=fork&n=5&source=weakness&pick=1" to
            AppRoute.TrainSession(SessionStart.Puzzles("fork", 5, pickTheme = true, source = SessionSource.Weakness)),
        "/train/puzzles?n=11" to AppRoute.TrainSession(SessionStart.Puzzles()),
        "/train/session/$REF" to AppRoute.TrainSession(SessionStart.Resume(REF)),
        "/train/session/$REF/summary?n=7" to AppRoute.SessionSummary(REF, 7),
        "/train/session/$REF/summary?n=41" to AppRoute.SessionSummary(REF),
    )

    @Test
    fun `at most twenty cards`() {
        val cards = (1..30).joinToString(",") { "m_$it" }
        val route = screen("/train/bank/session?cards=$cards") as AppRoute.TrainSession
        assertEquals(20, (route.start as SessionStart.Cards).cardRefs.size)
    }

    @Test
    fun weakness() = check(
        "/train/weakness?tab=clock&from=hub" to AppRoute.WeaknessProfile(WeaknessTab.Clock, source = "hub"),
        "/train/weakness/hanging-piece?from=home" to AppRoute.WeaknessProfile(drill = "hanging-piece", source = "home"),
    )

    @Test
    fun `learn catalogue`() = check(
        "/legends" to AppRoute.Learn(),
        "/legends?q=tal&era=soviet" to AppRoute.Learn(LearnSection.Legends("tal", LegendEra.Soviet)),
        "/legends/mikhail-tal" to AppRoute.Legend("mikhail-tal"),
        "/legends/$REF" to AppRoute.Legend(REF),
        "/legends/positions?p=opera-game&t=mateIn2,rc%3Adefence" to
            AppRoute.Learn(LearnSection.Positions("opera-game", listOf("mateIn2", "rc:defence"))),
        "/legends/positions/opera-game" to AppRoute.LegendPosition("opera-game"),
        "/openings?q=sicilian" to AppRoute.Learn(LearnSection.Openings(query = "sicilian")),
        "/openings/eco/B" to AppRoute.Learn(LearnSection.Openings(eco = 'b')),
        "/openings/ruy-lopez" to AppRoute.Opening("ruy-lopez"),
        "/openings/$REF" to AppRoute.Opening(REF),
    )

    @Test
    fun `guides, drills and lessons`() = check(
        "/learn" to AppRoute.Learn(),
        "/learn/legends" to AppRoute.Learn(LearnSection.LegendsGuide),
        "/learn/openings" to AppRoute.Learn(LearnSection.OpeningsGuide),
        "/learn/openings/drill/ruy-lopez" to AppRoute.OpeningDrill("ruy-lopez"),
        "/learn/lessons/tal-attack?from=home" to AppRoute.Lesson("tal-attack", LessonSource.Home),
        "/learn/lessons/tal-attack/complete" to AppRoute.Lesson("tal-attack"),
    )

    @Test
    fun `my games`() = check(
        "/games" to AppRoute.Games(),
        "/games?q=%20tal%20&result=loss,win,xx&tc=rapid&moments=1&source=chesscom&tournament=friday-arena" to AppRoute.Games(
            GamesFilter(
                query = "tal",
                results = listOf(GameResultFilter.Win, GameResultFilter.Loss),
                speeds = listOf(SpeedFilter.Rapid),
                withMoments = true,
                source = GameSource.ChessCom,
                tournament = "friday-arena",
            ),
        ),
    )

    @Test
    fun review() = check(
        "/review/$REF" to AppRoute.Review(REF),
        "/review/$REF?ply=23&m=1&tab=moves&from=home" to AppRoute.Review(REF, 23, 1, ReviewTab.Moves, "home"),
        "/review/$REF?ply=-9&m=x&tab=x" to AppRoute.Review(REF),
        "/analysis/$REF" to AppRoute.Review(REF),
        "/review/$REF/complete" to AppRoute.ReviewComplete(REF),
        "/review/$REF/share" to AppRoute.ReviewShare(REF),
        "/review/$REF/legend?tab=your_moves&ply=30" to AppRoute.LegendCompare(REF, CompareTab.YourMoves, 30),
        "/review/$REF/coach?ply=12&explain=1&from=moment" to
            AppRoute.ReviewCoach(REF, 12, explain = true, source = "moment"),
    )

    @Test
    fun practice() = check(
        "/practice?game=$REF&ply=24&from=moment" to AppRoute.Practice(PracticeStart.Game(REF, 24), "moment"),
        "/practice?position=$REF2" to AppRoute.Practice(PracticeStart.Position(REF2)),
        "/practice?fen=8%2F8%2F8%2F4k3%2F8%2F8%2F4P3%2F4K3+w+-+-+0+1" to
            AppRoute.Practice(PracticeStart.Fen("8/8/8/4k3/8/8/4P3/4K3 w - - 0 1")),
    )

    @Test
    fun profiles() = check(
        "/profile?tab=stats&pool=blitz" to AppRoute.Profile(ProfileTab.Stats, RatingPool.Blitz),
        "/profile/edit" to AppRoute.ProfileEdit,
        "/profile/$REF" to AppRoute.PlayerByRef(REF),
        "/@Tal_Fan" to AppRoute.Player("Tal_Fan"),
        "/%40Tal_Fan?tab=games" to AppRoute.Player("Tal_Fan", ProfileTab.Games),
        "/u/tal_fan" to AppRoute.Player("tal_fan"),
        "/p/tal_fan" to AppRoute.Player("tal_fan"),
    )

    @Test
    fun settings() {
        check("/settings" to AppRoute.Settings, "/membership" to AppRoute.SettingsDetail(SettingsSection.Membership))
        for (section in SettingsSection.entries) check("/settings/${section.key}" to AppRoute.SettingsDetail(section))
    }

    @Test
    fun `sign-in and onboarding`() {
        check(
            "/sign-in" to AppRoute.SignIn(),
            "/sign-in?redirect_url=%2Ftrain%2Fbank" to AppRoute.SignIn("/train/bank"),
            "/sign-up?returnTo=%2Fjoin%2F8KQ2XM7P" to AppRoute.SignUp("/join/8KQ2XM7P"),
            "/reset-password" to AppRoute.ResetPassword,
            "/onboarding" to AppRoute.Onboarding(),
        )
        for (step in OnboardingStep.entries) check("/onboarding/${step.key}" to AppRoute.Onboarding(step))
    }

    @Test
    fun `return addresses stay on our site`() {
        for (evil in listOf("https://evil.example/x", "//evil.example", "/\\evil.example", "javascript:alert(1)")) {
            assertEquals(evil, AppRoute.SignIn(), screen(WebAddress.of("sign-in", query = listOf("returnTo" to evil))))
        }
        assertEquals(AppRoute.SignIn("/train"), screen(WebAddress.of("sign-in", query = listOf("returnTo" to "$DEV/train"))))
    }

    @Test
    fun `membership and help`() = check(
        "/pricing" to AppRoute.Paywall(),
        "/pricing?reason=trial_used&returnTo=%2Ftrain" to AppRoute.Paywall(PaywallReason.TrialUsed, "/train"),
        "/help" to AppRoute.Help(),
        "/help#fair-use" to AppRoute.Help("fair-use"),
        "/contact?topic=billing&ref=req_12" to AppRoute.Contact(ContactTopic.Billing, "req_12"),
        "/privacy" to AppRoute.Legal(LegalDocument.Privacy),
        "/terms" to AppRoute.Legal(LegalDocument.Terms),
        "/cookies" to AppRoute.Legal(LegalDocument.Cookies),
        "/licenses" to AppRoute.Legal(LegalDocument.Licenses),
        "/how-we-grade" to AppRoute.HowWeGrade,
    )

    // Links that are not paths

    @Test
    fun `full addresses of our hosts`() = check(
        "$DEV/train" to AppRoute.Train,
        "https://www.playchess.tech/train" to AppRoute.Train,
        "https://PlayChess.tech/train?x=1" to AppRoute.Train,
        "https://www.playchess.tech" to AppRoute.Home,
        "replaychess://train/bank?view=due" to AppRoute.MistakeBank(BankView.Due),
        "replaychess:///train" to AppRoute.Train,
        "tech.playchess.app:/train" to AppRoute.Train,
    )

    @Test
    fun `other sites leave the app`() {
        for (link in listOf(
            "https://lichess.org/abc",
            "https://playchess.tech.evil.example/train",
            "https://playchess.tech@evil.example/train",
            "https://user@playchess.tech/train",
            "https://playchess.tech:8443/train",
            "mailto:hello@playchess.tech",
        )) {
            assertEquals(LinkTarget.External(link), parser.parse(link))
        }
    }

    @Test
    fun `what is not a link is refused`() {
        for (link in listOf("", "  ", "javascript:alert(1)", "intent://x#Intent;end", "file:///etc/hosts", "content://x", "train", "https:/x")) {
            assertNull(link, parser.parse(link))
        }
        assertNull(parser.parse("//evil.example/x"))
        assertNull(parser.parse("/train\u0000"))
    }

    @Test
    fun `unknown paths open on our own site only`() {
        for (path in listOf(
            "/blog/coaching", "/r/8kq2xm7p", "/position/$REF", "/tournament/$REF", "/try/$REF", "/native/other", "/\\evil.example",
        )) {
            assertEquals(path, LinkTarget.SitePage(DEV + path.replace("\\", "%5C")), parser.parse(path))
        }
        assertEquals(LinkTarget.SitePage("$DEV/blog"), parser.parse("https://playchess.tech/blog"))
    }

    @Test
    fun `a link of the app that leads nowhere says so`() {
        for (path in listOf(
            "/game/short", "/review/$REF/other", "/openings/eco/z", "/settings/secret", "/practice", "/@ab", "/train/bank/x", "/join/1",
            "/home/x", "/coach/x", "/queue/x", "/learn/x", "/legends/a/b", "/onboarding/x", "/profile/x", "/t/", "/s/!", "/u/a",
        )) {
            val route = AppRoute.NotFound(WebAddress.parse(path).path)
            for (link in listOf(path, "$path?utm_source=mail", "https://www.playchess.tech$path", "replaychess:/$path")) {
                assertEquals(link, LinkTarget.Screen(route), parser.parse(link))
            }
        }
        assertEquals(200, (screen("/game/" + "x".repeat(500)) as AppRoute.NotFound).path.length)
    }

    @Test
    fun `pages that need the browser leave the app`() {
        for (path in listOf("/api/me/export", "/admin", "/checkout/success?x=1", "/email/unsubscribe?t=1", "/.well-known/assetlinks.json")) {
            assertEquals(path, LinkTarget.External(DEV + path), parser.parse(path))
        }
    }

    // The way back

    @Test
    fun `every route survives the way to its web path and back`() {
        for (route in RouteSamples.all) {
            val path = route.webPath ?: continue
            assertEquals(path, route, screen(path))
        }
    }

    @Test
    fun `routes without a web address are known`() {
        val without = RouteSamples.all.filter { it.webPath == null }.map { it::class.simpleName }.toSet()
        assertEquals(
            setOf(
                "Search", "TrainSession", "AccountMenu", "BlockedPlayers", "PrivacyChoices", "Report", "NotFound", "Offline",
                "NotificationPrompt",
            ),
            without,
        )
        val sessions = RouteSamples.all.filterIsInstance<AppRoute.TrainSession>().filter { it.webPath == null }
        assertEquals(
            setOf(SessionStart.Weakness::class, SessionStart.Openings::class, SessionStart.Again::class),
            sessions.map { it.start::class }.toSet(),
        )
    }

    @Test
    fun `every route survives being saved with the back stack`() {
        for (route in RouteSamples.all) {
            val text = Json.encodeToString(AppRoute.serializer(), route)
            assertEquals(text, route, Json.decodeFromString(AppRoute.serializer(), text))
        }
    }

    @Test
    fun `the samples name every kind of route`() {
        val nested = AppRoute::class.java.declaredClasses.filter { AppRoute::class.java.isAssignableFrom(it) }
        val seen = RouteSamples.all.map { it::class.java }.toSet()
        assertEquals(emptyList<String>(), nested.filter { it !in seen }.map { it.simpleName })
        assertTrue(nested.size >= 45)
    }

    @Test
    fun `tab roots belong to their tab`() {
        for (tab in AppTab.entries) {
            assertTrue(tab.root.isTabRoot)
            assertEquals(tab, tab.root.tab)
        }
        for (route in RouteSamples.all.filter { it.isTabRoot }) assertEquals(route::class, route.tab!!.root::class)
    }
}
