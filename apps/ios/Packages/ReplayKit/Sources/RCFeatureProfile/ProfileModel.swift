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

    @ObservationIgnored private var isVisible = true
    @ObservationIgnored private var refreshing: Task<Void, Never>?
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

    /// False when a page that is already shown could not be loaded again.
    @discardableResult
    func load(reload: Bool = false) async -> Bool {
        if isOwn, profile == nil, let copy = await services.api.cached(.myProfileOverview())?.value { show(copy) }
        let before = profile
        // The viewer's part comes with the page, not after it: it may say that the page is not for them.
        async let asked = viewer(of: name)
        let fresh: PlayerProfile
        do {
            fresh = try await services.api.value(reload ? request.reloading() : request)
        } catch {
            switch error.code {
            case .cancelled: return true
            case .notFound, .gone: state = .missing
            default:
                if profile == nil { state = .failed }
                return profile == nil
            }
            return true
        }
        var viewer = await asked
        // An address with a ref, or an old name: now the name is known.
        if viewer == nil { viewer = await self.viewer(of: fresh.player.username) }
        guard !Task.isCancelled else { return true }
        if let viewer { take(viewer, of: fresh.player) }
        show(fresh)
        if reload || (before != nil && before != fresh) { await refreshParts() }
        return true
    }

    private var name: String? { if case .username(let name) = who { name } else { nil } }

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

    /// What was opened is asked for again and stays on the screen meanwhile; the rest loads when it is opened.
    private func refreshParts() async {
        let pool = currentPool, shipped = profile?.overview?.ratingHistory?.pool
        ratings = ratings.filter { $0.key == shipped || $0.key == pool }
        stats = stats.filter { $0.key == pool }
        async let rating: Void = loadRating(pool, again: true)
        async let numbers: Void = loadStats(pool, again: true)
        async let reached: Void = loadMilestones(again: true)
        _ = await (rating, numbers, reached)
    }

    // MARK: - Who looks

    private func viewer(of username: String?) async -> PlayerRelation? {
        guard let username, !isOwn, isSignedIn else { return nil }
        return try? await services.api.value(.playerRelation(username))
    }

    private func take(_ answer: PlayerRelation, of player: PlayerProfile.Player) {
        relation = answer
        guard let ticket = answer.presenceTicket else { return forgetPresence() }
        guard presence == nil else { return }
        let api = services.api
        let watch = PresenceWatch(of: player.ref, ticket: ticket, realtime: services.realtime) {
            (try? await api.value(.playerRelation(player.username)))?.presenceTicket
        }
        presence = watch
        if isVisible { watch.attach() }
    }

    private func forgetPresence() {
        presence?.detach()
        presence = nil
    }

    /// The page is on the screen, or is not any more: only then the server tells who is online.
    func watch(_ isVisible: Bool) {
        self.isVisible = isVisible
        if isVisible { presence?.attach() } else { presence?.detach() }
    }

    // MARK: - Changes elsewhere

    /// The own page follows reviews that end, milestones and edits on another device; the page of a player follows a block
    /// from the report sheet. Runs until it is cancelled. `changed`: the page was loaded again.
    func follow(pause: Duration = .seconds(3), _ changed: @escaping @MainActor () async -> Void) async {
        let events = services.realtime.events(
            isOwn ? ["analysis:done", "analysis:batch", "milestone:awarded", "profile:updated"] : ["blocks:changed"])
        defer {
            refreshing?.cancel()
            refreshing = nil
        }
        for await event in events {
            guard isOwn else {
                if event.payload["username"]?.stringValue?.lowercased() == profile?.player.username.lowercased(), !isBlocking { await loadRelation() }
                continue
            }
            // The reviews of an import end one after another.
            guard refreshing == nil else { continue }
            refreshing = Task {
                guard (try? await Task.sleep(for: pause)) != nil else { return }
                refreshing = nil
                await load(reload: true)
                await changed()
            }
        }
    }

    private func loadRelation() async {
        guard let player = profile?.player, let answer = await viewer(of: player.username) else { return }
        take(answer, of: player)
    }

    // MARK: - Parts

    /// `again`: what was opened before. The old value stays until the new one is there, also when that fails.
    func loadRating(_ pool: TimeClass, again: Bool = false) async {
        // The rating of the usual pool comes with the page.
        guard again ? ratings[pool] != nil && profile?.overview?.ratingHistory?.pool != pool : ratings[pool]?.value == nil,
              let name = profile?.player.username
        else { return }
        let old = ratings[pool]
        if !again { ratings[pool] = .loading }
        do {
            ratings[pool] = .loaded(try await services.api.value(isOwn ? .myRatingHistory(pool: pool) : .ratingHistory(of: name, pool: pool)))
        } catch {
            ratings[pool] = again ? old : error.code == .cancelled ? nil : .failed
        }
    }

    func loadStats(_ pool: TimeClass, again: Bool = false) async {
        guard again ? stats[pool] != nil : stats[pool]?.value == nil, let name = profile?.player.username else { return }
        let old = stats[pool]
        if !again { stats[pool] = .loading }
        do {
            stats[pool] = .loaded(try await services.api.value(isOwn ? .myStats(pool: pool) : .stats(of: name, pool: pool)))
        } catch {
            stats[pool] = again ? old : error.code == .cancelled ? nil : .failed
        }
    }

    func loadMilestones(again: Bool = false) async {
        guard again == (milestones.value != nil), let name = profile?.player.username else { return }
        let old = milestones
        if !again { milestones = .loading }
        do {
            milestones = .loaded(try await services.api.value(isOwn ? .myMilestones() : .milestones(of: name)))
        } catch {
            milestones = again ? old : error.code == .cancelled ? .loading : .failed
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
        if blocked { forgetPresence() } else { await loadRelation() }
        return true
    }
}
