import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCRealtime

@MainActor @Observable
final class PlayHubModel {
    enum Phase: Hashable {
        case loading
        case ready
        case failed(APIError)
    }

    /// Why the last game was not made. Any other choice clears it, except a missing membership.
    enum Failure: Hashable {
        case error(String)
        /// The position was taken away.
        case gone
        /// Too many: until then.
        case wait(until: Date)
        case dailyCap
    }

    struct LiveGame: Hashable {
        var ref: String
        var opponent: String?
    }

    private(set) var hasTournaments = false
    private(set) var phase = Phase.loading
    private(set) var hub: PlayHub?
    private(set) var liveGame: LiveGame?
    /// A game of a person without a membership, still on this device.
    private(set) var deviceGame: BotGameSnapshot?
    private(set) var failure: Failure?
    private(set) var isCreating = false
    private(set) var opening: OpeningPage?
    private(set) var choices: HubChoices
    var query = ""
    /// A 402: the server knows better than the last `me`.
    private var refusedReason: PaywallReason?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private let openingSlug: String?
    @ObservationIgnored private var keys = IntentKey()

    init(_ link: PlayHubLink, services: AppServices, navigator: any Navigator) {
        self.services = services
        self.navigator = navigator
        openingSlug = link.opening
        choices = HubChoices(link, prefs: services.prefs.value.play)
    }

    // MARK: What the screen shows

    var isMember: Bool { services.session.isMember && refusedReason == nil }

    /// Why this tab is not for this person. The bot is for everybody (ARCHITECTURE R22).
    var gate: PaywallReason? {
        guard !isMember, let me = services.session.me, selection.tab != .bot else { return nil }
        return refusedReason ?? me.entitlement.paywallReason
    }

    var selection: HubSelection {
        HubSelection(
            choices, prefs: services.prefs.value.play,
            context: HubContext(
                positions: hub?.positions ?? [], hasPositionOfTheDay: hub?.pod != nil, blitzRating: blitzRating,
                isMember: isMember))
    }

    var blitzRating: Int? { hub.flatMap { $0.ratings.blitz.known ? $0.ratings.blitz.rating : nil } }
    var isPractice: Bool { hub?.legendPractice ?? true }
    var canBeRated: Bool { selection.canBeRated(hub?.ratedSlugs ?? []) }
    var preview: HubPreview { HubPreview(selection, hub: hub, opening: opening) }
    var found: [PlayHub.Position] { LegendSearch.filter(hub?.positions ?? [], query) }
    var timeControl: TimeControl { selection.shownTimeControl(practice: isPractice) }
    /// A practice position is played at its own clock.
    var isTimeControlLocked: Bool { selection.tab == .legend && isPractice && selection.position?.tc != nil }

    var opponent: HubCopy.Opponent {
        let s = selection
        let legend = s.color.side.flatMap { mine in s.position.map { mine == .white ? $0.blackName : $0.whiteName } }
        return HubCopy.opponent(s, legendOpponent: legend, rating: hub.map { $0.ratings[timeControl.pool].rating })
    }

    var me: RCPlayer? {
        guard let user = services.session.me?.user else { return nil }
        let rating = hub.map { $0.ratings[timeControl.pool] }
        return RCPlayer(
            user.name, rating: rating.flatMap { $0.known ? RatingText.text($0.rating, games: $0.games) : nil },
            avatar: user.avatarUrl.flatMap(URL.init(string:)), seed: user.ref, look: .neutral)
    }

    private var isOffline: Bool { services.realtime.status == .offline }

    private var isOnlinePaused: Bool {
        guard selection.tab == .online, let notice = services.system.notice, notice.mode == .active else { return false }
        return notice.affects.contains(.online)
    }

    /// Why the button does nothing now, in the line below it.
    var blockedNote: String? {
        let tab = selection.tab
        // The bot of a person without a membership plays on the device: it needs nobody.
        if !isMember { return nil }
        if isOffline { return HubCopy.offline }
        if liveGame != nil, tab == .online || tab == .friend { return HubCopy.liveGameFirst }
        if isOnlinePaused { return HubCopy.onlinePaused }
        if tab == .legend, hub?.positions.isEmpty == false, !isPositionShown { return HubCopy.pickPosition }
        return nil
    }

    /// Only a position the person can see is played, never one that the search hides.
    private var isPositionShown: Bool {
        guard let position = selection.position else { return false }
        return found.contains { $0.slug == position.slug }
    }

    var canPlay: Bool {
        guard blockedNote == nil, !(selection.tab == .legend && !isPositionShown) else { return false }
        switch failure {
        case .wait, .dailyCap: return false
        default: return true
        }
    }

    /// A line that matters although the button works.
    var notice: String? {
        if !isMember { return HubCopy.deviceGame }
        guard let liveGame, selection.tab == .bot || selection.tab == .legend else { return nil }
        return HubCopy.liveEngine(liveGame.opponent)
    }

    var note: String {
        HubCopy.note(selection.tab, practice: isPractice, pool: timeControl.pool, color: selection.color)
    }

    // MARK: Loading

    func load() async {
        if services.session.isMember { refusedReason = nil }
        deviceGame = isMember ? nil : DeviceGames(services)?.unfinished
        if let openingSlug, opening == nil {
            opening = try? await services.api.value(.opening(openingSlug, version: services.session.me?.catalogVersion))
        }
        guard isMember else {
            // `me` may still be on its way; the screen asks again when it is there.
            if services.session.me != nil { phase = .ready }
            return
        }
        if hub == nil, let stored = await services.api.cached(.playHub()) { show(stored.value) }
        do {
            show(try await services.api.value(APIRequest.playHub().reloading()))
        } catch {
            if let reason = error.paywallReason {
                refusedReason = reason
                deviceGame = DeviceGames(services)?.unfinished
                phase = .ready
            } else if hub == nil, error.code != .cancelled {
                phase = .failed(error)
            }
        }
    }

    /// "Tournaments" is there when there is something behind it: a running, a coming or a finished arena.
    func lookForTournaments() async {
        if !hasTournaments, let stored = await services.api.cached(.tournaments(.live)) { count(stored.value) }
        if let answer = try? await services.api.value(APIRequest.tournaments(.live).reloading()) { count(answer) }
    }

    private func count(_ page: TournamentPage) {
        if let counts = page.counts { hasTournaments = counts.live + counts.upcoming + counts.finished > 0 }
    }

    private func show(_ hub: PlayHub) {
        self.hub = hub
        liveGame = hub.liveGame.map { LiveGame(ref: $0.ref, opponent: $0.opponentName) }
        phase = .ready
    }

    /// Keeps "You have a game in progress" true: a game can begin or end on another device.
    func watchLiveGame() async {
        for await _ in services.realtime.events("games:changed", "challenge:accepted", "queue:matched", RealtimeEvent.resync) {
            await load()
        }
    }

    /// Asked again now and then while the banner is there.
    func recheckLiveGame() async {
        while liveGame != nil {
            do { try await Task.sleep(for: Self.recheck) } catch { return }
            await load()
        }
    }

    private static let recheck = Duration.seconds(15)

    // MARK: Choices

    /// One choice: it shows at once and is remembered in the preferences where the web remembers it.
    private func choose(_ change: (inout HubChoices) -> Void, remember: ((inout PlayPreferences) -> Void)? = nil) {
        guard !isCreating else { return }
        change(&choices)
        if failure != .dailyCap || selection.tab != .friend { failure = nil }
        if let remember { services.prefs.update { remember(&$0.play) } }
    }

    func choose(tab: PlayTab) {
        services.analytics.capture("play_tab_changed", ["from": .string(selection.tab.rawValue), "to": .string(tab.rawValue)])
        choose { $0.tab = tab } remember: { $0.lastTab = tab }
    }

    func choose(position: String) { choose { $0.position = position } }
    func choose(tc: TimeControl) { choose { $0.tc = tc } remember: { $0.tc = tc } }
    func choose(strength: BotStrength) { choose { $0.strength = strength } remember: { $0.botStrength = strength } }
    func choose(friendStart: FriendStart) { choose { $0.friendStart = friendStart } remember: { $0.friendStart = friendStart } }
    func choose(rated: Bool) { choose { $0.friendRated = rated } remember: { $0.friendRated = rated } }
    func choose(onlinePosition: OnlinePosition) { choose { $0.onlinePosition = onlinePosition } remember: { $0.onlinePosition = onlinePosition } }

    /// The colour of the Legend and Friend tabs is for this game only.
    func choose(color: ColorChoice) {
        let tab = selection.tab
        choose { $0.colors[tab] = color } remember: {
            switch tab {
            case .bot: $0.colorBot = color
            case .online: $0.colorOnline = color
            case .legend, .friend: break
            }
        }
    }

    func forgetOpening() { opening = nil }

    // MARK: Playing

    func play() {
        guard canPlay, !isCreating, gate == nil else { return }
        failure = nil
        let s = selection
        services.analytics.capture("play_cta_clicked", [
            "tab": .string(s.tab.rawValue), "tc": .string(timeControl.rawValue), "color": .string(s.color.rawValue),
        ])
        switch s.tab {
        case .online: navigator.push(.queue(s.queueLink))
        case .legend where isPractice:
            guard let slug = s.position?.slug else { return }
            // The hero's side is the server's own default.
            navigator.push(.legendStart(slug: slug, entry: .playhub, color: s.color))
        case .legend:
            guard let game = s.newPositionGame else { return }
            create(game)
        case .bot:
            guard isMember else { return playOnDevice(s) }
            create(s.newBotGame(openingRef: opening?.ref))
        case .friend: createChallenge(s.newChallenge(ratedSlugs: hub?.ratedSlugs ?? []), opponent: s.opponent)
        }
    }

    private func create(_ game: NewGame) {
        run {
            let created: CreatedGame<GameState> = try await self.services.api.value(.createGame(game, key: self.keys.key(for: game)))
            self.navigator.push(.game(ref: created.game.state.ref))
        }
    }

    private func createChallenge(_ challenge: NewChallenge, opponent: String?) {
        run {
            let created = try await self.services.api.value(.createChallenge(challenge, key: self.keys.key(for: challenge)))
            await self.services.api.keep(created.challenge, as: .challenge(created.code))
            ChallengeLinks.shared.remember(created, opponent: opponent)
            self.navigator.push(.challenge(code: created.code))
        }
    }

    private func playOnDevice(_ s: HubSelection) {
        guard let games = DeviceGames(services) else { return }
        let ref = games.start(
            human: s.color.side ?? (Bool.random() ? .white : .black), strength: s.strength, tc: s.tc,
            startFEN: opening?.fen ?? FEN.initial, id: UUID().uuidString.lowercased())
        navigator.push(.game(ref: ref))
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        isCreating = true
        Task {
            defer { isCreating = false }
            do {
                try await work()
                keys.finish()
            } catch let error as APIError {
                failed(error)
            } catch {}
        }
    }

    private func failed(_ error: APIError) {
        services.analytics.capture("play_create_failed", ["tab": .string(selection.tab.rawValue), "code": .string(error.code.rawValue)])
        if error.code == .cancelled { return }
        if error.reason == "already_in_game", let ref = error.details?["gameRef"]?.stringValue {
            liveGame = LiveGame(ref: ref, opponent: nil)
            Task { await load() }
            return
        }
        if let reason = error.paywallReason {
            refusedReason = reason
            return
        }
        switch error.status {
        case 404:
            failure = .gone
            choices.position = nil
            Task { await load() }
        case 429:
            if error.details?["window"]?.stringValue == "day" || error.reason == "challenge_daily_limit" {
                failure = .dailyCap
            } else {
                waitUntil(services.clock.now.addingTimeInterval((error.retryAfter ?? .seconds(30)).inSeconds))
            }
        default: failure = .error(HubCopy.createError(error))
        }
    }

    private func waitUntil(_ end: Date) {
        failure = .wait(until: end)
        Task {
            try? await Task.sleep(for: .seconds(max(1, end.timeIntervalSince(services.clock.now))))
            if failure == .wait(until: end) { failure = nil }
        }
    }

    // MARK: Elsewhere

    func openLiveGame() { liveGame.map { navigator.push(.game(ref: $0.ref)) } }
    func openDeviceGame() { deviceGame.map { navigator.push(.game(ref: $0.ref)) } }
    func openTournaments() { navigator.push(.tournaments()) }
    func openLegends() { navigator.switchTab(.learn) }
    func openPaywall() { if let gate { navigator.showPaywall(gate) } }
    func now() -> Date { services.clock.now }
}
