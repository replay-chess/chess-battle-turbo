import RCData
import SwiftUI

/// Who looks at a Learn screen (docs/native/analysis/09 §2.1).
enum Visitor: String, Sendable {
    case out, none, lapsed, member

    @MainActor
    init(_ session: any SessionStoreProtocol) {
        if session.isMember {
            self = .member
        } else if !session.isSignedIn {
            self = .out
        } else {
            self = session.me?.entitlement.state == .lapsed ? .lapsed : .none
        }
    }

    /// The label of a button that only a member can use. No price and no promise of a trial here: only the store knows
    /// what it can offer this person, and the paywall says it (ARCHITECTURE R29).
    func label(_ own: String, to purpose: String) -> String {
        switch self {
        case .out: "Sign In to \(purpose)"
        case .none: "Become a Member to \(purpose)"
        case .lapsed: "Renew to \(purpose)"
        case .member: own
        }
    }
}

/// Everything a Learn screen has to know about the person.
@MainActor
struct LearnAccess {
    let session: any SessionStoreProtocol

    var visitor: Visitor { Visitor(session) }

    /// Lessons and legend practice sit behind a switch of the server. For a member without it they are not there at all;
    /// everybody else meets sign-in or the paywall first.
    var showsPractice: Bool { visitor != .member || session.flag("learn-v3") }

    var catalogVersion: String? { session.me?.catalogVersion }
}

extension Navigator {
    /// All legends, after a screen that leads nowhere: the first screen of the Learn tab. A guest has no tabs and gets the
    /// list in place of that screen.
    func openLegends(_ services: AppServices) {
        if services.session.isSignedIn { push(.legends) } else { replace(.legends) }
    }

    /// A screen for members: sign-in for a guest (the shell comes back here), the paywall for a person without a
    /// membership.
    func openForMember(_ route: AppRoute, _ services: AppServices, surface: String, context: PaywallContext = .coaching) {
        let visitor = Visitor(services.session)
        guard visitor != .member else { return push(route) }
        services.analytics.capture("learn_paywall_hit", ["surface": .string(surface), "visitor": .string(visitor.rawValue)])
        if visitor == .out {
            push(route)
        } else {
            showPaywall(services.session.me?.entitlement.paywallReason ?? .expired, context: context)
        }
    }
}
