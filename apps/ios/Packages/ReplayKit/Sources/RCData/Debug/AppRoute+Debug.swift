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
        case "maintenance": self = .maintenance
        case "updateRequired": self = .updateRequired
        case "notFound": self = .notFound(path: option.map { "/" + $0 })
        case "notificationPrompt": self = .notificationPrompt(option.flatMap(NotificationPromptEntry.init(rawValue:)) ?? .settings)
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
