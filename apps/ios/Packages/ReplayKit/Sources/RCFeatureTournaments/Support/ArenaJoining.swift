import Foundation
import Observation
import RCData

/// "Join": from the invite, the lobby and the running arena.
@MainActor @Observable
final class ArenaJoining {
    private(set) var isJoining = false
    private(set) var problem: String?
    /// The server said the arena's state is another one: the screen loads it again.
    @ObservationIgnored var onChanged: () -> Void = {}

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator

    init(services: AppServices, navigator: any Navigator) {
        self.services = services
        self.navigator = navigator
    }

    enum Gate: Hashable {
        case signedOut
        case notMember(PaywallReason)

        var title: String {
            switch self {
            case .signedOut: "Sign In to Join"
            case .notMember(let reason): MemberText.button(reason)
            }
        }
    }

    /// What stands between the person and the arena.
    var gate: Gate? {
        guard services.session.isSignedIn else { return .signedOut }
        guard let me = services.session.me, !me.entitlement.member else { return nil }
        return .notMember(me.entitlement.paywallReason)
    }

    func join(_ slug: String, code: String?, cap: Int?) async -> TournamentJoined? {
        guard !isJoining else { return nil }
        problem = nil
        switch gate {
        case .signedOut:
            JoinIntent.shared.remember(slug, by: nil)
            navigator.push(.signIn)
            return nil
        case .notMember(let reason):
            JoinIntent.shared.remember(slug, by: myRef)
            navigator.showPaywall(reason, context: .tournaments)
            return nil
        case nil: break
        }
        isJoining = true
        defer { isJoining = false }
        do {
            let joined = try await services.api.value(APIRequest.joinTournament(slug, inviteCode: code))
            JoinIntent.shared.forget()
            services.haptics.play(.achievement)
            return joined
        } catch {
            if let reason = error.paywallReason {
                JoinIntent.shared.remember(slug, by: myRef)
                navigator.showPaywall(reason, context: .tournaments)
            } else {
                problem = ArenaCopy.joinFailed(error, cap: cap)
                if error.status == 409 { onChanged() }
            }
            return nil
        }
    }

    /// Back from the sign-in or the purchase that a tap on Join began: true once.
    func takesUpIntent(_ slug: String) -> Bool {
        guard gate == nil, let myRef else { return false }
        return JoinIntent.shared.take(slug, by: myRef)
    }

    private var myRef: String? { services.session.me?.user.ref }
}

/// The arena somebody wanted to join when the app asked them to sign in or to become a member first. It lives in memory
/// for half an hour (`apps/web/features/tournaments/autojoin.ts`), and only for the person who tapped.
@MainActor
final class JoinIntent {
    static let shared = JoinIntent()
    private var slug: String?
    /// Nil when nobody was signed in: whoever signs in then is the one who tapped.
    private var person: String?
    private var at = Date.distantPast
    static let lasts: TimeInterval = 1800

    func remember(_ slug: String, by person: String?, now: Date = .now) {
        self.slug = slug
        self.person = person
        at = now
    }

    func forget() { slug = nil }

    func take(_ slug: String, by person: String, now: Date = .now) -> Bool {
        guard self.slug == slug, self.person == nil || self.person == person, now.timeIntervalSince(at) < Self.lasts else { return false }
        forget()
        return true
    }
}
