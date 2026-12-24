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

    @Test("sheets and covers lie on each other, each with its own stack")
    func modals() {
        signedIn()
        nav.push(.account)  // a sheet, whatever the call
        nav.push(.settings(.sounds))
        #expect(nav.modals.count == 1)
        #expect(nav.modals[0].path == [.settings(.sounds)])
        nav.showPaywall(.trialUsed)
        nav.showPaywall(.trialUsed)
        #expect(nav.modals.count == 2)
        #expect(nav.modals[1].isFullScreen)
        nav.pop()
        nav.pop()
        #expect(nav.modals[0].path == [])
        // Dragged away by hand.
        nav.modal(at: 0, fullScreen: false).wrappedValue = nil
        #expect(nav.modals.isEmpty)
        #expect(nav.topRoute == .home)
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
