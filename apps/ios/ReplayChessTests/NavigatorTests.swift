import Foundation
import RCData
import Testing

@testable import ReplayChessApp

@MainActor @Suite("Navigator")
struct NavigatorTests {
    private let nav: AppNavigator
    private let ref = "cmh2k3l4m0001abcd1234efgh"

    init() {
        let router = LinkRouter(
            base: URL(string: "https://www.playchess.tech")!, hosts: ["www.playchess.tech"], schemes: ["replaychess", "tech.playchess.app"])
        nav = AppNavigator(router: router, openExternally: { _ in })
    }

    private func signedIn() { nav.setRoot(.main) }

    @Test("each tab keeps its own stack")
    func tabs() {
        signedIn()
        nav.switchTab(.train)
        nav.push(.mistakeBank())
        nav.tapTab(.home)
        nav.push(.search)
        #expect(nav.stacks[.home] == [.search])
        nav.tapTab(.train)
        #expect(nav.tab == .train)
        #expect(nav.stacks[.train] == [.mistakeBank()])
        // The current tab: first to its first screen, then to the top of it.
        nav.tapTab(.train)
        #expect(nav.stacks[.train] == [])
        #expect(nav.reselectCounts[.train] == nil)
        nav.tapTab(.train)
        #expect(nav.reselectCounts[.train] == 1)
        #expect(nav.visited == [.home, .train])
    }

    @Test("a link opens in its own tab and does not stack twice")
    func links() {
        signedIn()
        #expect(nav.open(link: "/train/bank"))
        #expect(nav.open(link: "/train/bank"))
        #expect(nav.tab == .train)
        #expect(nav.stacks[.train] == [.mistakeBank()])
        #expect(nav.isShowing(link: "/train/bank"))
        #expect(!nav.isShowing(link: "/home"))

        #expect(nav.open(url: URL(string: "tech.playchess.app://review/\(ref)?ply=12")!))
        #expect(nav.tab == .review)
        #expect(nav.topRoute.traits.hidesTabBar)
        #expect(nav.isShowing(link: "/review/\(ref)"))
        #expect(!nav.open(link: "/api/me"))
        #expect(!nav.open(link: "//evil.example/home"))
    }

    @Test("a link to a tab's first screen replaces it, with its parameters")
    func rootLinks() {
        signedIn()
        nav.push(.search)
        nav.open(.play(PlayHubLink(tab: .bot)))
        #expect(nav.tab == .play)
        #expect(nav.stacks[.play] == [])
        #expect(nav.roots[.play] == .play(PlayHubLink(tab: .bot)))
        #expect(nav.rootVersions[.play] == 1)
        // From a screen it is the same: a first screen has no way back.
        nav.push(.home)
        #expect(nav.tab == .home)
        #expect(nav.stacks[.home] == [])
    }

    @Test("a link waits until somebody is signed in and set up")
    func pending() {
        nav.open(link: "/train/bank")
        #expect(nav.pending == .mistakeBank())
        nav.setRoot(.signedOut)
        #expect(nav.guestStack.isEmpty)
        nav.setRoot(.onboarding(.goals))
        #expect(nav.pending == .mistakeBank())
        nav.setRoot(.main)
        #expect(nav.pending == nil)
        #expect(nav.tab == .train)
        #expect(nav.topRoute == .mistakeBank())
    }

    @Test("guests see public screens, and come back to them after signing in")
    func guests() {
        nav.setRoot(.signedOut)
        nav.push(.legends)
        nav.push(.legend(slug: "tal"))
        #expect(nav.guestStack == [.legends, .legend(slug: "tal")])
        nav.setRoot(.main)
        #expect(nav.tab == .learn)
        #expect(nav.stacks[.learn] == [.legend(slug: "tal")])
        #expect(nav.guestStack.isEmpty)

        // A private screen asks for the sign-in and opens afterwards.
        nav.setRoot(.signedOut)
        nav.push(.legends)
        nav.push(.settings())
        #expect(nav.guestStack.isEmpty)
        nav.setRoot(.main)
        #expect(nav.topRoute == .settings())
    }

    @Test("signing out leaves nothing of the last person")
    func signOut() {
        signedIn()
        nav.open(.mistakeBank())
        nav.present(.account)
        nav.setRoot(.signedOut)
        #expect(nav.stacks.isEmpty)
        #expect(nav.modals.isEmpty)
        #expect(nav.pending == nil)
        nav.setRoot(.main)
        #expect(nav.tab == .home)
        #expect(nav.topRoute == .home)
        #expect(nav.visited == [.home])
    }

    @Test("a cover has a stack of its own, a sheet closes before the next screen")
    func modals() {
        signedIn()
        nav.push(.account)  // a sheet, whatever the call
        nav.present(.privacyChoices)
        #expect(nav.modals.map(\.root) == [.account, .privacyChoices])
        // Dragged away by hand.
        nav.modal(at: 1, .panel).wrappedValue = nil
        #expect(nav.modals.map(\.root) == [.account])
        nav.push(.settings(.sounds))
        #expect(nav.modals.isEmpty)
        #expect(nav.stacks[.home] == [.settings(.sounds)])

        nav.showPaywall(.trialUsed)
        nav.showPaywall(.trialUsed)
        #expect(nav.modals.count == 1)
        #expect(nav.modals[0].isFullScreen)
        nav.push(.legal(.terms))
        nav.present(.privacyChoices)
        nav.push(.legal(.privacy))
        #expect(nav.modals.count == 1)
        #expect(nav.modals[0].path == [.legal(.terms), .legal(.privacy)])
        nav.pop()
        nav.pop()
        #expect(nav.modals[0].path == [])
        // A cover's first screen is replaced by a screen in the tab.
        nav.replace(.membership)
        #expect(nav.modals.isEmpty)
        #expect(nav.stacks[.home] == [.settings(.sounds), .membership])
    }

    @Test("a link of ours with a bad id leads nowhere, a page that only the web has goes to the browser")
    func unknownLinks() {
        var opened: [String] = []
        let router = LinkRouter(base: URL(string: "https://www.playchess.tech")!, hosts: ["www.playchess.tech"], schemes: ["replaychess"])
        let nav = AppNavigator(router: router, openExternally: { opened.append($0.absoluteString) })
        nav.setRoot(.main)
        #expect(!nav.open(link: "/game/not-an-id"))
        #expect(!nav.open(link: "/review/1"))
        #expect(!nav.open(link: "/@"))
        #expect(opened.isEmpty)
        #expect(nav.open(link: "/about"))
        #expect(nav.open(link: "/r/abcd1234"))
        #expect(opened == ["https://www.playchess.tech/about", "https://www.playchess.tech/r/abcd1234"])
        #expect(nav.topRoute == .home)
    }

    @Test("the app can refuse a sheet")
    func refuses() {
        signedIn()
        nav.mayPresent = { $0 != .notificationPrompt(.bankAdd) }
        nav.present(.notificationPrompt(.bankAdd))
        #expect(nav.modals.isEmpty)
        nav.push(.notificationPrompt(.settings))
        #expect(nav.modals.count == 1)
    }

    @Test("every family of links opens its screen, from outside and from a cold start", arguments: [
        ("/play?tab=bot", "play", AppTab.play), ("/play/online?tc=5%2B3", "queue", .play), ("/queue?tc=10%2B0", "queue", .play),
        ("/challenge/new", "play", .play), ("/play/friend/ABCD2345", "challenge", .play), ("/join/ABCD2345", "join", .play),
        ("/play/legend/opera-game", "legendStart", .play), ("/s/abcd2345", "sharedPosition", .play),
        ("/game/cmh2k3l4m0001abcd1234efgh", "game", .play), ("/tournaments", "tournaments", .play), ("/tournaments/friday", "tournament", .play),
        ("/t/friday", "tournament", .play), ("/t/friday/join?c=ABCD2345", "tournamentJoin", .play), ("/t/friday/results", "tournamentResults", .play),
        ("/join-tournament/ABCD2345", "tournamentInvite", .play), ("/review/cmh2k3l4m0001abcd1234efgh", "review", .review),
        ("/review/cmh2k3l4m0001abcd1234efgh/complete", "reviewComplete", .review), ("/analysis/cmh2k3l4m0001abcd1234efgh", "review", .review),
        ("/practice?game=cmh2k3l4m0001abcd1234efgh&ply=4", "practice", .review), ("/games?result=win", "games", .review),
        ("/train", "train", .train), ("/train/bank", "mistakeBank", .train), ("/train/bank/session?plan=1", "trainSession", .train),
        ("/train/weakness", "weaknessProfile", .train), ("/home", "home", .home), ("/coach", "coach", .home),
        ("/legends", "legends", .learn), ("/legends/mikhail-tal", "legend", .learn), ("/openings", "openings", .learn),
        ("/openings/italian-game", "opening", .learn), ("/learn/lessons/opera-game", "lesson", .learn), ("/learn/legends", "legendsGuide", .learn),
        ("/settings", "settings", .home), ("/settings/notifications", "settings", .home), ("/settings/membership", "membership", .home),
        ("/profile", "profile", .home), ("/@knightowl_88", "player", .home), ("/u/knightowl_88", "player", .home), ("/p/knightowl_88", "player", .home),
    ])
    func families(link: String, name: String, tab: AppTab) {
        for address in ["https://www.playchess.tech" + link, "replaychess://" + link, "tech.playchess.app://" + link.dropFirst(link.hasPrefix("/@") ? 0 : 1)] {
            let router = LinkRouter(
                base: URL(string: "https://www.playchess.tech")!, hosts: ["www.playchess.tech"], schemes: ["replaychess", "tech.playchess.app"])
            let warm = AppNavigator(router: router, openExternally: { _ in Issue.record("left the app") })
            warm.setRoot(.main)
            #expect(warm.open(url: URL(string: address)!), "\(address)")
            #expect(warm.topRoute.name == name, "\(address)")
            #expect(warm.tab == tab, "\(address)")
            // The link starts the app: it waits for the session.
            let cold = AppNavigator(router: router, openExternally: { _ in Issue.record("left the app") })
            #expect(cold.open(url: URL(string: address)!))
            cold.setRoot(.main)
            #expect(cold.topRoute == warm.topRoute, "\(address)")
            // Signed out: a public screen, or the sign-in screen and then the link.
            let guest = AppNavigator(router: router, openExternally: { _ in Issue.record("left the app") })
            guest.setRoot(.signedOut)
            #expect(guest.open(url: URL(string: address)!))
            #expect((guest.guestStack.last ?? guest.pending)?.name == name, "\(address)")
            guest.setRoot(.main)
            #expect(guest.topRoute == warm.topRoute, "\(address)")
        }
    }

    @Test("the app comes back to where it was")
    func place() throws {
        signedIn()
        nav.open(.mistakeBank())
        nav.open(.review(ReviewLink(ref: ref, ply: 12)))
        nav.switchTab(.play)
        nav.push(.tournaments())
        nav.push(.queue(QueueLink(timeControl: .m5i3)))
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let place = nav.place(window: "w", now: now)
        let stored = try JSONDecoder().decode(AppPlace.self, from: JSONEncoder().encode(place))
        #expect(stored == place)
        #expect(stored.isFresh(now + 3600))
        #expect(!stored.isFresh(now + 4 * 3600))
        #expect(!stored.isFresh(now - 60))

        let next = AppNavigator(
            router: LinkRouter(base: URL(string: "https://www.playchess.tech")!, hosts: ["www.playchess.tech"], schemes: ["replaychess"]),
            openExternally: { _ in })
        next.restore(stored)
        next.setRoot(.main)
        #expect(next.tab == .play)
        // The search for an opponent does not start again.
        #expect(next.stacks[.play] == [.tournaments()])
        #expect(next.stacks[.train] == [.mistakeBank()])
        #expect(next.stacks[.review] == [.review(ReviewLink(ref: ref, ply: 12))])
        #expect(next.visited == [.play])
    }

    @Test("a game never plays inside a sheet, and replaces the screen before it")
    func games() {
        signedIn()
        nav.present(.account)
        nav.push(.queue(QueueLink(timeControl: .m5i3)))
        #expect(nav.modals.isEmpty)
        nav.replace(.game(ref: ref))
        #expect(nav.stacks[.home] == [.game(ref: ref)])
        #expect(nav.isShowingGame)
        nav.pop()
        #expect(nav.topRoute == .home)
    }
}
