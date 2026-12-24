import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeaturePlay

@MainActor
@Suite("Play hub: what is chosen")
struct HubSelectionTests {
    private let positions: [PlayHub.Position]
    private let hub: PlayHub

    init() async throws {
        let stage = try await FixtureStage()
        hub = try await stage.services.api.value(.playHub())
        positions = hub.positions
    }

    private func selection(
        _ link: PlayHubLink = PlayHubLink(), _ prefs: PlayPreferences = PlayPreferences(), rating: Int? = nil, pod: Bool = true,
        isMember: Bool = true
    ) -> HubSelection {
        HubSelection(
            HubChoices(link, prefs: prefs), prefs: prefs,
            context: HubContext(positions: positions, hasPositionOfTheDay: pod, blitzRating: rating, isMember: isMember))
    }

    @Test("without anything: online, 5+3, a random colour, rated")
    func defaults() {
        let s = selection()
        #expect(s.tab == .online && s.tc == .m5i3 && s.color == .random && s.strength == .s1200 && s.friendRated)
        #expect(s.position?.slug == positions.first?.slug)
        #expect(s.onlinePosition == .legend)
        #expect(selection(pod: false).onlinePosition == .start)
    }

    @Test("the preferences win over the defaults, the link over the preferences")
    func precedence() {
        var prefs = PlayPreferences()
        prefs.lastTab = .bot
        prefs.tc = .m10i0
        prefs.colorBot = .black
        prefs.botStrength = .s1600
        let remembered = selection(prefs: prefs)
        #expect(remembered.tab == .bot && remembered.tc == .m10i0 && remembered.color == .black && remembered.strength == .s1600)
        let linked = selection(PlayHubLink(tab: .online, timeControl: .m1i0, color: .white), prefs)
        #expect(linked.tab == .online && linked.tc == .m1i0 && linked.color == .white)
    }

    private func selection(prefs: PlayPreferences) -> HubSelection { selection(PlayHubLink(), prefs) }

    @Test("the colour of a link is for the tab that it opens")
    func colorOfOneTab() {
        var choices = HubChoices(PlayHubLink(tab: .online, color: .black), prefs: PlayPreferences())
        choices.tab = .bot
        #expect(HubSelection(choices, prefs: PlayPreferences(), context: HubContext()).color == .white)
    }

    @Test("a username opens the Friend tab, an opening the Bot tab, and no membership the Bot tab")
    func impliedTabs() {
        #expect(selection(PlayHubLink(opponent: "sam")).tab == .friend)
        #expect(selection(PlayHubLink(opening: "italian-game")).tab == .bot)
        #expect(selection(isMember: false).tab == .bot)
        #expect(selection(PlayHubLink(tab: .online), isMember: false).tab == .online)
    }

    @Test("the strength is the step nearest to the rating, a tie goes down", arguments: [
        (100, BotStrength.s400), (600, .s400), (601, .s800), (1107, .s1200), (1400, .s1200), (1801, .s2000), (2900, .s2000),
    ])
    func nearest(_ rating: Int, _ step: BotStrength) {
        #expect(BotStrength.nearest(rating) == step)
        #expect(selection(rating: rating).strength == step)
    }

    @Test("a legend position starts from the side of its hero")
    func heroSide() {
        #expect(selection(PlayHubLink(tab: .legend, position: "byrne-fischer-1956")).color == .black)
        #expect(selection(PlayHubLink(tab: .legend, position: "opera-game")).color == .white)
        #expect(selection(PlayHubLink(tab: .legend, position: "gone")).position?.slug == positions.first?.slug)
    }

    @Test("a friend game from a position is rated only when the position is balanced")
    func rated() {
        let s = selection(PlayHubLink(tab: .friend, friendStart: .legend))
        #expect(s.newChallenge(ratedSlugs: []).rated == false)
        #expect(s.newChallenge(ratedSlugs: hub.ratedSlugs).rated)
        #expect(selection(PlayHubLink(tab: .friend)).newChallenge(ratedSlugs: []).rated)
        #expect(selection(PlayHubLink(tab: .friend, friendRated: false)).newChallenge(ratedSlugs: []).rated == false)
    }

    @Test("a practice position is played at its own clock")
    func practiceClock() {
        let s = selection(PlayHubLink(tab: .legend, position: "topalov-shirov-1998", timeControl: .m1i0))
        #expect(s.shownTimeControl(practice: true) == .m3i2)
        #expect(s.shownTimeControl(practice: false) == .m1i0)
    }

    @Test("the search looks at the start of every word", arguments: [
        ("tal", 0), ("mor", 1), ("MORPHY paris", 1), ("1999", 1), ("kasp top", 1), ("m", 5), ("  ", 5), ("rosen", 1), ("attack", 2), ("zzz", 0),
    ])
    func search(_ query: String, _ count: Int) {
        #expect(LegendSearch.filter(positions, query).count == count)
    }
}

@MainActor
@Suite("Play hub: what the button does")
struct PlayHubModelTests {
    private func hub(_ link: PlayHubLink, _ scenario: String = "member-default", connects: Bool = false) async throws -> (PlayHubModel, FixtureStage) {
        let stage = try await FixtureStage(scenario, connects: connects)
        let model = PlayHubModel(link, services: stage.services, navigator: stage.navigator)
        await model.load()
        return (model, stage)
    }

    @Test("online goes to the queue with the choices")
    func online() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .online, timeControl: .m10i0, color: .white, onlinePosition: .start))
        #expect(model.phase == .ready)
        model.play()
        #expect(stage.navigator.last == .push(.queue(QueueLink(timeControl: .m10i0, position: .start, color: .white))))
    }

    @Test("a legend position goes to its own start")
    func legend() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .legend, position: "opera-game"))
        #expect(model.isTimeControlLocked)
        model.play()
        #expect(stage.navigator.last == .push(.legendStart(slug: "opera-game", entry: .playhub, color: .white)))
    }

    @Test("a position that the search hides is not played")
    func hidden() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .legend, position: "opera-game"))
        model.query = "fischer"
        #expect(!model.canPlay && model.blockedNote == HubCopy.pickPosition)
        model.play()
        #expect(stage.navigator.steps.isEmpty)
        model.choose(position: "byrne-fischer-1956")
        #expect(model.canPlay)
    }

    @Test("a friend game makes one link and opens it")
    func friend() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .friend, timeControl: .m5i3))
        model.play()
        model.play()  // the second tap of a double tap
        #expect(await stage.until { stage.navigator.last != nil })
        guard case .push(.challenge(let code)) = stage.navigator.last else { return #expect(Bool(false), "no challenge") }
        #expect(ChallengeLinks.shared.url(code)?.contains(code) == true)
        #expect(stage.requests.filter { $0 == "POST /api/challenges" }.count == 1)
    }

    @Test("choices are remembered, the colour of a friend game is not")
    func remembers() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .bot))
        model.choose(tc: .m3i2)
        model.choose(strength: .s1600)
        model.choose(color: .black)
        #expect(stage.services.prefs.value.play.tc == .m3i2)
        #expect(stage.services.prefs.value.play.botStrength == .s1600)
        #expect(stage.services.prefs.value.play.colorBot == .black)
        model.choose(tab: .friend)
        model.choose(color: .black)
        #expect(stage.services.prefs.value.play.lastTab == .friend)
        #expect(model.selection.color == .black)
        model.choose(tab: .online)
        #expect(model.selection.color == (stage.services.prefs.value.play.colorOnline ?? .random))
    }

    @Test("without a membership the bot plays on the device, and everything else shows the membership card")
    func nonMember() async throws {
        let (model, stage) = try await hub(PlayHubLink(), "non-member")
        #expect(model.selection.tab == .bot && model.gate == nil && model.canPlay)
        #expect(model.notice == HubCopy.deviceGame)
        #expect(!stage.requests.contains { $0.contains("/api/play/hub") })
        model.play()
        guard case .push(.game(let ref)) = stage.navigator.last else { return #expect(Bool(false), "no game") }
        #expect(ref.hasPrefix(DeviceGames.prefix))
        let games = try #require(DeviceGames(stage.services))
        #expect(games.unfinished?.ref == ref && games.unfinished?.isOnServer == false)
        #expect(!stage.requests.contains { $0.hasPrefix("POST /api/games") })
        model.choose(tab: .friend)
        #expect(model.gate != nil)
        model.openPaywall()
        #expect(stage.navigator.last == .paywall(model.gate!))
    }

    @Test("offline says so")
    func offline() async throws {
        let (model, stage) = try await hub(PlayHubLink(tab: .bot), "offline", connects: true)
        let hold = stage.services.realtime.hold(.user)
        #expect(await stage.until { stage.services.realtime.status == .offline })
        #expect(!model.canPlay && model.blockedNote == HubCopy.offline)
        hold.release()
    }

    @Test("a server error stays on the hub with a way to try again")
    func fails() async throws {
        let (model, _) = try await hub(PlayHubLink(tab: .bot), "errors-500")
        guard case .failed = model.phase else { return #expect(Bool(false), "\(model.phase)") }
    }

    @Test("the way to the tournaments is there when there are some")
    func tournaments() async throws {
        let (model, stage) = try await hub(PlayHubLink())
        #expect(!model.hasTournaments)
        await model.lookForTournaments()
        #expect(model.hasTournaments)
        model.openTournaments()
        #expect(stage.navigator.last == .push(.tournaments()))
    }
}
