import Foundation
import Observation
import RCData
import RCRealtime

/// One player's page: the public part, what the person who looks may do, and the tabs as they are opened.
@MainActor
@Observable
final class ProfileModel {
    enum Who: Hashable {
        case me
        case username(String)
        case ref(String)
    }

    enum State {
        case loading
        case failed
        /// 404. For the person's own page: no username yet.
        case missing
        case loaded(PlayerProfile)
    }

    /// Something that loads by itself, once per key.
    enum Part<Value> {
        case loading
        case failed
        case loaded(Value)

        var value: Value? { if case .loaded(let value) = self { value } else { nil } }
    }

    private(set) var state = State.loading
    /// Nil when signed out, on the person's own page, and while it is not known.
    private(set) var relation: PlayerRelation?
    private(set) var presence: PresenceWatch?
    private(set) var ratings: [TimeClass: Part<RatingHistory>] = [:]
    private(set) var stats: [TimeClass: Part<PlayerStats>] = [:]
    private(set) var milestones: Part<Milestones> = .loading
    private(set) var isBlocking = false
    var pool: TimeClass?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored let who: Who

    init(who: Who, services: AppServices) {
        // A link to the person's own public page still shows it as others see it.
        self.who = who
        self.services = services
    }

    // MARK: - What the page shows

    var profile: PlayerProfile? { if case .loaded(let profile) = state { profile } else { nil } }
    var isOwn: Bool { who == .me }
    var isSignedIn: Bool { services.session.me != nil }
    var isMember: Bool { services.session.isMember }
    /// Somebody looks at their own page as others see it.
    var isSelf: Bool { isOwn || relation?.relation == .`self` || (profile != nil && profile?.player.ref == services.session.me?.user.ref) }
    /// The player shares only the name, or does not share with this person. Both look the same (nobody is told of a block).
    var isLimited: Bool { profile?.access == .limited || (!isSelf && relation?.access == .limited) }
    var isBlocked: Bool { relation?.blocked == true }
    var canChallenge: Bool { !isSelf && !isBlocked && relation?.canChallenge == true }
    var showsWeakness: Bool { isOwn && isMember && services.session.flag("weakness") }
    var currentPool: TimeClass { pool ?? profile?.overview?.defaultPool ?? .rapid }
    var pools: [TimeClass] { TimeClass.shown(with: profile?.overview?.defaultPool) }
    /// Online, and what they play. Never for somebody who hides it.
    var online: Presence? { isBlocked || isLimited || presence?.presence?.online != true ? nil : presence?.presence }

    // MARK: - Loading

    func load(reload: Bool = false) async {
        if isOwn, profile == nil, let copy = await services.api.cached(.myProfileOverview())?.value { show(copy) }
        do {
            show(try await services.api.value(reload ? request.reloading() : request))
            if reload {
                stats = [:]
                ratings = ratings.filter { $0.key == profile?.overview?.ratingHistory?.pool }
                milestones = .loading
            }
        } catch {
            switch error.code {
            case .cancelled: return
            case .notFound, .gone: state = .missing
            default: if profile == nil { state = .failed }
            }
            return
        }
        await loadRelation()
    }

    private var request: APIRequest<PlayerProfile> {
        switch who {
        case .me: .myProfileOverview()
        case .username(let name): .player(name)
        case .ref(let ref): .player(ref: ref)
        }
    }

    private func show(_ profile: PlayerProfile) {
        state = .loaded(profile)
        if let history = profile.overview?.ratingHistory { ratings[history.pool] = .loaded(history) }
    }

    private func loadRelation() async {
        guard !isOwn, isSignedIn, let player = profile?.player else { return }
        guard let answer = try? await services.api.value(.playerRelation(player.username)) else { return }
        relation = answer
        guard presence == nil, let ticket = answer.presenceTicket else { return }
        let api = services.api
        let watch = PresenceWatch(of: player.ref, ticket: ticket, realtime: services.realtime) {
            (try? await api.value(.playerRelation(player.username)))?.presenceTicket
        }
        presence = watch
        watch.attach()
    }

    func watch(_ isVisible: Bool) {
        if isVisible { presence?.attach() } else { presence?.detach() }
    }

    func loadRating(_ pool: TimeClass) async {
        guard ratings[pool]?.value == nil, let name = profile?.player.username else { return }
        ratings[pool] = .loading
        do {
            ratings[pool] = .loaded(try await services.api.value(isOwn ? .myRatingHistory(pool: pool) : .ratingHistory(of: name, pool: pool)))
        } catch {
            ratings[pool] = error.code == .cancelled ? nil : .failed
        }
    }

    func loadStats(_ pool: TimeClass) async {
        guard stats[pool]?.value == nil, let name = profile?.player.username else { return }
        stats[pool] = .loading
        do {
            stats[pool] = .loaded(try await services.api.value(isOwn ? .myStats(pool: pool) : .stats(of: name, pool: pool)))
        } catch {
            stats[pool] = error.code == .cancelled ? nil : .failed
        }
    }

    func loadMilestones() async {
        guard milestones.value == nil, let name = profile?.player.username else { return }
        milestones = .loading
        do {
            milestones = .loaded(try await services.api.value(isOwn ? .myMilestones() : .milestones(of: name)))
        } catch {
            milestones = error.code == .cancelled ? .loading : .failed
        }
    }

    // MARK: - Blocking

    /// True when it worked. The page changes at once and goes back when the server refuses.
    func setBlocked(_ blocked: Bool) async -> Bool {
        guard let player = profile?.player, !isBlocking else { return false }
        isBlocking = true
        defer { isBlocking = false }
        let before = relation
        relation?.blocked = blocked
        do {
            if blocked { _ = try await services.api.value(.block(player.username)) } else { _ = try await services.api.value(.unblock(player.username)) }
        } catch {
            relation = before
            return false
        }
        if !blocked { await loadRelation() }
        return true
    }
}
