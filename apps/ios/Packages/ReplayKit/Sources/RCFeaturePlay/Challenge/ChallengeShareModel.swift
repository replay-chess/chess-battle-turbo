import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

/// The sender's screen of a friend challenge (docs/native/analysis/10 §5.1): it waits until the friend opens the link.
@MainActor @Observable
final class ChallengeShareModel {
    enum Phase: Hashable {
        case loading
        case failed(APIError)
        /// The link is not there any more, or is somebody else's.
        case missing
        case waiting
        case joined(gameRef: String)
        case expired
        case cancelled
    }

    private(set) var phase = Phase.loading
    private(set) var challenge: Challenge?
    private(set) var ratings: PlayHub.Ratings?
    private(set) var isCancelling = false
    private(set) var isCreating = false
    /// Why Cancel or New Link did not work.
    private(set) var problem: String?
    /// For a moment after Copy Link.
    private(set) var justCopied = false

    let code: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var keys = IntentKey()
    @ObservationIgnored private var watch: ChallengeWatch?
    @ObservationIgnored private var hasLeft = false
    @ObservationIgnored var toast: (String) -> Void = { _ in }

    init(_ code: String, services: AppServices, navigator: any Navigator) {
        self.code = code
        self.services = services
        self.navigator = navigator
    }

    var url: URL { ChallengeLinks.shared.url(code).flatMap(URL.init(string:)) ?? services.config.webURL("/join/\(code)") }
    var opponentName: String? { ChallengeLinks.shared.opponent(code) }
    var me: RCPlayer { ownPlayer(services, pool: challenge?.tc.preset?.pool, ratings: ratings) }
    var waited: Milliseconds { challenge.map { max(0, Int(services.clock.now.timeIntervalSince($0.createdAt) * 1000)) } ?? 0 }

    // MARK: Life

    func appear() {
        guard watch == nil else { return }
        hasLeft = false
        let watch = ChallengeWatch(code: code, realtime: services.realtime) { [weak self] in self?.received($0) }
        watch.attach()
        self.watch = watch
    }

    func disappear() {
        hasLeft = true
        watch?.detach()
        watch = nil
    }

    func load() async {
        if ratings == nil { ratings = await services.api.cached(.playHub())?.value.ratings }
        if challenge == nil, let stored = await services.api.cached(.challenge(code)) { show(stored.value) }
        do {
            show(try await services.api.value(APIRequest.challenge(code).reloading()))
        } catch {
            if error.status == 404 || error.status == 410 {
                phase = .missing
            } else if challenge == nil, error.code != .cancelled {
                phase = .failed(error)
            }
        }
    }

    private func show(_ c: Challenge) {
        guard c.creator.ref == services.session.me?.user.ref else { return navigator.replace(.join(code: code)) }
        challenge = c
        switch c.status {
        case .accepted:
            if let ref = c.gameRef { joined(ref) } else { phase = .missing }
        case .expired: phase = .expired
        case .cancelled: phase = .cancelled
        case .open, .declined, .unavailable, .unknown:
            if case .joined = phase { return }
            phase = c.expiresAt <= services.clock.now ? .expired : .waiting
        }
    }

    /// Until the link ends by itself.
    func waitForTheEnd() async {
        guard phase == .waiting, let challenge else { return }
        do { try await Task.sleep(for: .seconds(max(0, challenge.expiresAt.timeIntervalSince(services.clock.now)))) } catch { return }
        if phase == .waiting { phase = .expired }
    }

    private func received(_ event: ChallengeWatch.Event) {
        switch event {
        case .accepted(let ref, _): joined(ref)
        case .declined(let name): toast(ChallengeCopy.declined(name))
        case .reload: Task { await load() }
        }
    }

    private func joined(_ ref: String) {
        if case .joined = phase { return }
        phase = .joined(gameRef: ref)
        services.sounds.play(.notify)
        services.haptics.play(.offerReceived)
        announce("Your friend joined.")
        Task {
            try? await Task.sleep(for: Self.joinedShown)
            openGame()
        }
    }

    private static let joinedShown = Duration.seconds(1)

    // MARK: Buttons

    func openGame() {
        guard !hasLeft, case .joined(let ref) = phase else { return }
        hasLeft = true
        navigator.replace(.game(ref: ref))
    }

    func copied() {
        justCopied = true
        services.haptics.play(.valueStep)
        announce(ChallengeCopy.copiedLine)
        Task {
            try? await Task.sleep(for: .seconds(2))
            justCopied = false
        }
    }

    func cancel() {
        guard phase == .waiting, !isCancelling else { return }
        isCancelling = true
        problem = nil
        Task {
            defer { isCancelling = false }
            do throws(APIError) {
                _ = try await services.api.value(APIRequest<NoContent>.cancelChallenge(code))
                phase = .cancelled
            } catch {
                if let ref = error.details?["gameRef"]?.stringValue { return joined(ref) }
                if error.status == 404 { phase = .cancelled } else { problem = ChallengeCopy.cancelFailed(error) }
            }
        }
    }

    /// The same options again. A position from a shared link is not named by the server: then the hub asks for new ones.
    var canRepeat: Bool { repeated != nil }

    private var repeated: NewChallenge? {
        guard let c = challenge, let tc = c.tc.preset, let color = c.creatorColor else { return nil }
        switch c.startFrom {
        case .start: return NewChallenge(start: .start, tc: tc, color: color, rated: c.rated)
        case .legend: return c.position?.slug.map { NewChallenge(start: .legend(slug: $0), tc: tc, color: color, rated: c.rated) }
        case .shared, .unknown: return nil
        }
    }

    func createAgain() {
        guard let next = repeated else { return openHub() }
        guard !isCreating else { return }
        isCreating = true
        problem = nil
        Task {
            defer { isCreating = false }
            do throws(APIError) {
                let created = try await services.api.value(.createChallenge(next, key: keys.key(for: next)))
                await services.api.keep(created.challenge, as: .challenge(created.code))
                ChallengeLinks.shared.remember(created, opponent: opponentName)
                keys.finish()
                navigator.replace(.challenge(code: created.code))
            } catch {
                if let reason = error.paywallReason { return navigator.showPaywall(reason) }
                if let ref = error.details?["gameRef"]?.stringValue { return navigator.push(.game(ref: ref)) }
                problem = error.status == 429 ? HubCopy.dailyCap : ChallengeCopy.createFailed
            }
        }
    }

    func openHub() { navigator.push(.play(PlayHubLink(tab: .friend))) }
}
