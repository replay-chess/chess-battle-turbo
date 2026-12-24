#if DEBUG
import Foundation

extension AppRoute {
    /// Screens without a web path, for `-RCRoute`: "app:account", "app:paywall/trial_used", "app:onboarding/goals".
    public init?(debugName: String) {
        guard debugName.hasPrefix("app:") else { return nil }
        let parts = debugName.dropFirst(4).split(separator: "/").map(String.init)
        let option = parts.count > 1 ? parts[1] : nil
        switch parts.first {
        case "account": self = .account
        case "blockedPlayers": self = .blockedPlayers
        case "privacyChoices": self = .privacyChoices
        case "report":
            switch option {
            case "coachAnswer": self = .report(.coachAnswer(ref: "cmdebug0000000000000000ca"))
            case "sharedPosition": self = .report(.sharedPosition(code: "abcdefghjk"))
            case "tournament": self = .report(.tournament(name: "Friday Arena", hostRef: "cmdebug0000000000000000ho", hostName: "vera_b"))
            case "puzzle": self = .report(.puzzle(id: "00sHx", fen: "q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17"))
            default: self = .report(.player(ref: "cmdebug0000000000000000pl", name: "salty_sven", username: "salty_sven"))
            }
        case "maintenance": self = .maintenance
        case "updateRequired": self = .updateRequired
        case "notFound": self = .notFound(path: option.map { "/" + $0 })
        case "notificationPrompt": self = .notificationPrompt(option.flatMap(NotificationPromptEntry.init(rawValue:)) ?? .settings)
        case "offline": self = .offline
        case "search": self = .search
        case "signIn": self = .signIn
        case "signUp": self = .signUp
        case "resetPassword": self = .resetPassword
        case "onboarding": self = .onboarding(option.flatMap(OnboardingStep.init(rawValue:)))
        case "paywall": self = .paywall(option.flatMap(PaywallReason.init(rawValue:)) ?? .trialAvailable)
        default: return nil
        }
    }
}
#endif
