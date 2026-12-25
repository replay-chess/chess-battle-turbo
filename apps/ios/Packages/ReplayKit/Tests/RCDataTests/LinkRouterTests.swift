import Foundation
import RCTestSupport
import Testing

@testable import RCData

private let ref = "cmh2k3l4m0001abcd1234efgh"
private let ref2 = "cmh2k3l4m0002abcd1234efgh"

private let router = LinkRouter(
    base: URL(string: "https://www.playchess.tech")!, hosts: ["www.playchess.tech", "playchess.tech"],
    schemes: ["replaychess", "tech.playchess.app"])

@Suite("Link router")
struct LinkRouterTests {
    @Test("every path family of the specs", arguments: [
        ("/", .home), ("/home", .home), ("/home/", .home),
        // Play (10 §2.7, §11)
        ("/play", .play()),
        ("/play?tab=bot&strength=800&color=black", .play(PlayHubLink(tab: .bot, color: .black, strength: .s800))),
        ("/play?tab=friend&opponent=@Martin_K&rated=0&from=legend", .play(PlayHubLink(tab: .friend, friendStart: .legend, friendRated: false, opponent: "martin_k"))),
        ("/play?tab=online&tc=5+3&pos=start", .play(PlayHubLink(tab: .online, timeControl: .m5i3, onlinePosition: .start))),
        ("/play?tc=15%2B10", .play(PlayHubLink(timeControl: .m15i10))),
        ("/play?position=kasparov-topalov-1999", .play(PlayHubLink(position: "kasparov-topalov-1999"))),
        ("/play?opening=italian-game", .play(PlayHubLink(opening: "italian-game"))),
        ("/play/online?tc=3%2B2&pos=start&color=white", .queue(QueueLink(timeControl: .m3i2, position: .start, color: .white))),
        ("/play/online?tc=3+2", .queue(QueueLink(timeControl: .m3i2))),
        ("/queue?tc=10%2B0", .queue(QueueLink(timeControl: .m10i0))),
        ("/challenge/new?opponent=tal_fan_77", .play(PlayHubLink(tab: .friend, opponent: "tal_fan_77"))),
        ("/play/friend/7Q2KX9MD", .challenge(code: "7Q2KX9MD")),
        ("/join/7q2k-x9md", .join(code: "7Q2KX9MD")),
        ("/play/legend/kasparov-topalov-1999?entry=detail&color=w", .legendStart(slug: "kasparov-topalov-1999", entry: .detail, color: .white)),
        ("/s/7q2kx9md", .sharedPosition(code: "7Q2KX9MD")),
        ("/game/\(ref)", .game(ref: ref)),
        // Tournaments (10 §11)
        ("/tournaments", .tournaments()),
        ("/tournaments?tab=upcoming&t=friday-blitz", .tournaments(tab: .upcoming, selected: "friday-blitz")),
        ("/tournaments/friday-blitz", .tournament(slug: "friday-blitz")),
        ("/t/friday-blitz", .tournament(slug: "friday-blitz")),
        ("/t/friday-blitz?view=board&c=7q2kx9md", .tournament(slug: "friday-blitz", view: .board, code: "7Q2KX9MD")),
        ("/t/friday-blitz/join?c=7Q2KX9MD&i=abc", .tournamentJoin(slug: "friday-blitz", code: "7Q2KX9MD", inviter: "abc")),
        ("/t/friday-blitz/results", .tournamentResults(slug: "friday-blitz")),
        ("/join-tournament/7Q2KX9MD?i=abc", .tournamentInvite(code: "7Q2KX9MD", inviter: "abc")),
        // Train (07 §14)
        ("/train", .train),
        ("/train/bank", .mistakeBank()),
        ("/train/bank?view=all&theme=fork&phase=endgame&source=missed", .mistakeBank(BankLink(view: .all, theme: "fork", phase: .endgame, source: .missed))),
        ("/train/session/\(ref)", .trainSession(.resume(ref))),
        ("/train/session/\(ref)/summary?n=12", .trainSummary(ref: ref, graded: 12)),
        ("/train/session/\(ref)/summary?n=99", .trainSummary(ref: ref)),
        ("/train/weakness", .weaknessProfile),
        ("/train/weakness/loose-pieces?from=home", .weaknessDrill(pattern: "loose-pieces")),
        // Learn (09)
        ("/legends", .legends), ("/legends/mikhail-tal", .legend(slug: "mikhail-tal")),
        ("/legends/positions", .legendPositions), ("/legends/positions/tal-larsen-1965", .legendPosition(slug: "tal-larsen-1965")),
        ("/learn/legends", .legendsGuide), ("/openings", .openings), ("/openings/eco/C", .openingsFamily("c")),
        ("/openings/italian-game", .opening(slug: "italian-game")), ("/learn/openings", .openingsGuide),
        ("/learn/openings/drill/italian-game", .openingDrill(slug: "italian-game")),
        ("/learn/lessons/the-greek-gift?from=plan", .lesson(slug: "the-greek-gift", from: .plan)),
        ("/learn/lessons/the-greek-gift?from=mars", .lesson(slug: "the-greek-gift")),
        ("/learn/lessons/the-greek-gift/complete", .lessonComplete(slug: "the-greek-gift")),
        // Review and coach (08)
        ("/games", .games()),
        ("/games?q=tal&result=loss,win&tc=blitz&moments=1&source=chesscom", .games(GamesFilter(search: "tal", results: [.win, .loss], speeds: [.blitz], momentsOnly: true, source: .chesscom))),
        ("/games?q=t&result=nope", .games()),
        ("/review/\(ref)", .review(ReviewLink(ref: ref))),
        ("/review/\(ref)?ply=37&tab=moves&from=game_over", .review(ReviewLink(ref: ref, tab: .moves, ply: 37, from: .gameOver))),
        ("/review/\(ref)?m=2", .review(ReviewLink(ref: ref, moment: 1))),
        ("/review/\(ref)?m=9&ply=-1", .review(ReviewLink(ref: ref, ply: -1))),
        ("/analysis/\(ref)", .review(ReviewLink(ref: ref))),
        ("/review/\(ref)/complete", .reviewComplete(ref: ref)), ("/review/\(ref)/share", .reviewShare(ref: ref)),
        ("/review/\(ref)/legend?tab=legend_moves&ply=8", .legendCompare(ref: ref, tab: .legendMoves, ply: 8)),
        ("/review/\(ref)/coach?ply=36&explain=1&q=Why+not+Rxf5%3F&from=moment", .coach(CoachLink(gameRef: ref, ply: 36, explain: true, question: "Why not Rxf5?", from: .moment))),
        ("/coach?q=What%20next", .coach(CoachLink(question: "What next"))),
        ("/practice?game=\(ref)&ply=24", .practice(.game(ref: ref, ply: 24))),
        ("/practice?game=\(ref)", .practice(.game(ref: ref, ply: nil))),
        ("/practice?position=\(ref)", .practice(.position(ref))),
        ("/practice?fen=8%2F8%2F8%2F4k3%2F8%2F8%2F4K3%2F4R3%20w%20-%20-%200%201", .practice(.fen("8/8/8/4k3/8/8/4K3/4R3 w - - 0 1"))),
        // Profile and settings (11 §1)
        ("/profile", .profile()), ("/profile?tab=stats", .profile(tab: .stats)), ("/profile?tab=xyz", .profile()),
        ("/@knightowl_88", .player(username: "knightowl_88")), ("/@knightowl_88?tab=games", .player(username: "knightowl_88", tab: .games)),
        ("/u/knightowl_88", .player(username: "knightowl_88")), ("/p/knightowl_88", .player(username: "knightowl_88")),
        ("/profile/\(ref)", .playerRef(ref)), ("/profile/edit", .profileEdit),
        ("/settings", .settings()), ("/settings/sounds", .settings(.sounds)), ("/settings/connected", .settings(.connected)),
        ("/settings/membership", .membership), ("/membership", .membership),
        ("/help", .help), ("/help#fair-use", .helpPart("fair-use")), ("/help#no such part", .help), ("/contact", .contact), ("/how-we-grade#weakness", .howWeGrade), ("/privacy", .legal(.privacy)), ("/licenses", .legal(.licenses)),
        // Membership and auth
        ("/pricing", .paywall(.trialAvailable)), ("/pricing?reason=ended", .paywall(.expired)), ("/checkout/activating", .membership),
        ("/sign-in", .signIn), ("/sign-in/factor-one", .signIn), ("/sign-up/verify", .signUp), ("/reset-password", .resetPassword),
        ("/onboarding", .onboarding()), ("/onboarding/level", .onboarding(.level)),
        ("/native/lichess?code=abc&state=xyz", .lichessCallback(code: "abc", state: "xyz", error: nil)),
    ] as [(String, AppRoute)])
    func table(path: String, route: AppRoute) { #expect(router.target(path) == .route(route)) }

    /// `apps/web/features/train/session-spec.ts`, case by case.
    @Test("runner links make the same session as on the web", arguments: [
        ("/train/bank/session", .due()),
        ("/train/bank/session?from=home", .due(source: .home)),
        ("/train/bank/session?plan=1&card=m_abc", .daily),
        ("/train/bank/session?card=m_abc", .cards(["m_abc"], source: .solveOne)),
        ("/train/bank/session?card=bad&cards=m_a,p_b,m_a,nope", .cards(["m_a", "p_b"])),
        ("/train/bank/session?game=\(ref)", .game(ref)),
        ("/train/bank/session?theme=fork&source=own&practice=1", .filter(theme: "fork", source: .own, practice: true)),
        ("/train/bank/session?theme=%3Cscript%3E", .due()),
        ("/train/bank/session?practice=1", .filter(practice: true)),
        ("/train/bank/session?s=\(ref)&plan=1", .resume(ref)),
        ("/train/puzzles", .puzzles()),
        ("/train/puzzles?theme=rc:loosePiece&n=3&source=plan", .puzzles(theme: "rc:loosePiece", count: 3, source: .plan)),
        ("/train/puzzles?n=11&pick=1", .puzzles(picker: true)),
        ("/train/puzzles?s=\(ref)", .resume(ref)),
    ] as [(String, TrainSessionLink)])
    func sessions(path: String, link: TrainSessionLink) { #expect(router.route(path) == .trainSession(link)) }

    @Test("a bank session takes at most 20 cards")
    func cardLimit() {
        let keys = (1...30).map { "m_\($0)" }
        #expect(router.route("/train/bank/session?cards=" + keys.joined(separator: ",")) == .trainSession(.cards(Array(keys.prefix(20)))))
    }

    @Test("a queue link that is not valid opens the hub's Online tab", arguments: [
        "/play/online", "/play/online?tc=4+4", "/play/online?tc=5+3&pos=mars", "/play/online?tc=5+3&color=green", "/queue",
    ])
    func brokenQueue(path: String) { #expect(router.route(path) == .play(PlayHubLink(tab: .online))) }

    @Test("pages without a screen open in the in-app browser", arguments: [
        "/blog", "/blog/how-we-grade", "/r/7q2kx9md", "/careers", "/tournament/\(ref)", "/position/\(ref)", "/try",
        "/legends/\(ref)", "/openings/\(ref)", "/game/not-a-ref", "/learn/unknown/thing", "/u/a", "/review/\(ref)/what", "/practice",
        "/practice?game=\(ref)&fen=8/8/8/8/8/8/8/8",
    ])
    func browser(path: String) throws {
        #expect(router.target(path) == .web(try #require(URL(string: "https://www.playchess.tech" + path))))
    }

    @Test("what must never open", arguments: [
        "/api/me", "/.well-known/apple-app-site-association", "//evil.example/review", "/\\evil.example", "javascript:alert(1)",
        "file:///etc/passwd", "review/abc", "", "   ", "/sso-callback?x=1", "data:text/html,hi",
    ])
    func refused(link: String) { #expect(router.target(link) == nil) }

    @Test("universal links on our hosts, other sites outside")
    func hosts() throws {
        #expect(router.target("https://playchess.tech/t/friday-blitz") == .route(.tournament(slug: "friday-blitz")))
        #expect(router.target("https://WWW.PLAYCHESS.TECH/train") == .route(.train))
        let lichess = try #require(URL(string: "https://lichess.org/abc"))
        #expect(router.target(lichess) == .external(lichess))
        let look = try #require(URL(string: "https://www.playchess.tech.evil.example/train"))
        #expect(router.target(look) == .external(look))
        #expect(router.target("mailto:hello@playchess.tech") == .external(try #require(URL(string: "mailto:hello@playchess.tech"))))
    }

    @Test("the app's own scheme, with and without an empty host")
    func scheme() {
        #expect(router.target("replaychess://review/\(ref)?ply=3") == .route(.review(ReviewLink(ref: ref, ply: 3))))
        #expect(router.target("replaychess:///review/\(ref)?ply=3") == .route(.review(ReviewLink(ref: ref, ply: 3))))
        #expect(router.target("replaychess://") == .route(.home))
        #expect(router.target("replaychess://lichess?code=a&state=b") == .route(.lichessCallback(code: "a", state: "b", error: nil)))
        #expect(router.target("replaychess://api/me") == nil)
    }

    @Test("codes as people type them")
    func codes() {
        #expect(router.route("/join/7q2k%20x9md") == .join(code: "7Q2KX9MD"))
        #expect(router.route("/join/oil0oil0") == .join(code: "01100110"))
        #expect(router.route("/join/7Q2KX9M") == nil)
        #expect(router.route("/join/7Q2KX9MU") == nil)
    }

    @Test("a long question is cut, not refused")
    func longQuestion() throws {
        let q = String(repeating: "a", count: 700)
        guard case .coach(let link) = router.route("/coach?q=\(q)") else { throw Failure.wrongRoute }
        #expect(link.question?.count == 500)
    }

    enum Failure: Error { case wrongRoute }
}

@Suite("App route")
struct AppRouteTests {
    static let samples: [AppRoute] = [
        .home, .play(), .play(PlayHubLink(tab: .legend, position: "a-b", opening: "c", timeControl: .m30i0, color: .random, strength: .s2000, friendStart: .start, friendRated: true, onlinePosition: .legend, opponent: "abc")),
        .queue(QueueLink(timeControl: .m1i0, position: .start, color: .black)), .challenge(code: "7Q2KX9MD"), .join(code: "7Q2KX9MD"),
        .legendStart(slug: "a", entry: .playhub, color: .black), .sharedPosition(code: "7Q2KX9MD"), .game(ref: ref),
        .tournaments(tab: .finished, selected: "x"), .tournament(slug: "x", view: .standings, code: "7Q2KX9MD"),
        .tournamentJoin(slug: "x", code: "7Q2KX9MD", inviter: "t g"), .tournamentInvite(code: "7Q2KX9MD", inviter: "t"), .tournamentResults(slug: "x"),
        .train, .mistakeBank(BankLink(view: .due, theme: "rc:x1", phase: .opening, source: .own)),
        .trainSession(.resume(ref)), .trainSession(.daily), .trainSession(.due()), .trainSession(.due(source: .home)),
        .trainSession(.cards(["m_a"], source: .solveOne)), .trainSession(.cards(["m_a", "o_b"], source: .home)),
        .trainSession(.game(ref)), .trainSession(.filter(theme: "fork", phase: .endgame, source: .missed, practice: true)),
        .trainSession(.puzzles(theme: "fork", count: 5, picker: true, source: .summary)), .trainSummary(ref: ref, graded: 0),
        .weaknessProfile, .weaknessDrill(pattern: "a-b"), .legends, .legend(slug: "a"), .legendPositions, .legendPosition(slug: "a"),
        .legendsGuide, .openings, .openingsFamily("e"), .opening(slug: "a"), .openingsGuide, .openingDrill(slug: "a"),
        .lesson(slug: "a", from: .weakness), .lessonComplete(slug: "a"),
        .games(), .games(GamesFilter(search: "a&b=c d", results: [.win, .draw], speeds: [.bullet, .classical], momentsOnly: true, source: .lichess, tournament: "x")),
        .review(ReviewLink(ref: ref, tab: .coach, ply: -1, moment: 2, from: .home)), .reviewComplete(ref: ref), .reviewShare(ref: ref),
        .legendCompare(ref: ref, tab: .yourMoves, ply: 0), .practice(.game(ref: ref2, ply: 0)), .practice(.position(ref)),
        .practice(.fen("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")),
        .coach(), .coach(CoachLink(question: "Why 100% & not +3?", from: .palette)), .coach(CoachLink(gameRef: ref, ply: 0, explain: true, from: .phoneTopBar)),
        .profile(tab: .milestones), .player(username: "Ab_1", tab: .stats), .playerRef(ref), .profileEdit,
        .settings(), .settings(.training), .membership, .help, .helpPart("fair-use"), .contact, .howWeGrade, .legal(.cookies),
        .signIn, .signUp, .resetPassword, .onboarding(), .onboarding(.activating),
    ]

    @Test("webPath leads back to the same route", arguments: samples)
    func roundTrip(route: AppRoute) throws {
        let path = try #require(route.webPath)
        #expect(router.route(path) == route, "\(path)")
    }

    @Test("a plus in a time control survives the trip")
    func plus() { #expect(AppRoute.queue(QueueLink(timeControl: .m5i3)).webPath == "/play/online?tc=5%2B3&pos=legend&color=random") }

    @Test("the roots of the tabs are in their own tab and show the brand", arguments: AppTab.allCases)
    func roots(tab: AppTab) {
        #expect(tab.root.traits.tab == tab)
        #expect(tab.root.traits.topBar == .brand)
        #expect(!tab.root.traits.hidesTabBar)
    }

    /// `hidesTabBar()` in `apps/web/lib/nav/destinations.ts`, plus the app's own full-screen players.
    @Test("immersive routes hide the tab bar")
    func immersive() {
        for r: AppRoute in [.game(ref: ref), .review(ReviewLink(ref: ref)), .reviewComplete(ref: ref), .trainSession(.daily), .trainSession(.puzzles())] {
            #expect(r.traits.hidesTabBar, "\(r.name)")
        }
        for r: AppRoute in [.home, .play(), .games(), .train, .mistakeBank(), .trainSummary(ref: ref)] {
            #expect(!r.traits.hidesTabBar, "\(r.name)")
        }
    }

    @Test("pieces are never dragged where the edge swipe goes back")
    func swipe() {
        for r: AppRoute in [.game(ref: ref), .trainSession(.daily), .lesson(slug: "a"), .openingDrill(slug: "a"), .practice(.position(ref))] {
            #expect(!r.traits.allowsSwipeBack, "\(r.name)")
        }
    }

    /// ARCHITECTURE R12: a person without a membership can use these.
    @Test("what non-members can use")
    func nonMembers() {
        for r: AppRoute in [.game(ref: ref), .legends, .opening(slug: "a"), .tournaments(), .profile(), .settings()] {
            #expect(r.traits.access != .member, "\(r.name)")
        }
    }

    @Test("names carry no ids")
    func names() {
        #expect(AppRoute.home.name == "home")
        #expect(AppRoute.game(ref: ref).name == "game")
        #expect(AppRoute.trainSession(.resume(ref)).name == "trainSession")
    }
}

@Test("every screen without a web path has a debug name")
func debugNames() {
    let routes: [AppRoute] = [
        .account, .blockedPlayers, .privacyChoices, .maintenance, .updateRequired, .paywall(.trialUsed),
        .report(.coachAnswer(ref: "a")),
    ]
    for route in routes {
        #expect(route.webPath == nil)
        #expect(AppRoute(debugName: "app:\(route.name)")?.name == route.name)
    }
    #expect(AppRoute(debugName: "app:paywall/trial_used") == .paywall(.trialUsed))
    #expect(AppRoute(debugName: "/account") == nil)
}
