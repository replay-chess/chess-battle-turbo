import Foundation

/// Why a part of the app is closed, in words (docs/native/analysis/02 §8.1). For the paywall, and for the card that a member
/// screen shows in place of its content (`RCRenewCard`, ARCHITECTURE R12). Without a price: that one is the store's and
/// stands on the paywall. A trial is named only when `trialDays` says that the store gives one (R29).
public struct PaywallWords: Hashable, Sendable {
    public var title: String
    public var message: String
    /// What the button of a card in place says. It leads to the paywall, or to Membership for a pause.
    public var button: String

    /// `part`: what is closed here, as in "to keep \(part)": "asking the coach", "reviewing your games".
    public init(_ reason: PaywallReason, part: String = "getting coached", trialDays: Int? = nil) {
        let saved = "Your games, reviews and Mistake Bank are saved."
        switch reason {
        case .trialAvailable where trialDays != nil:
            title = "Start your free trial"
            message = "Everything in a membership for \(trialDays ?? 0) days, free. Cancel any time."
            button = "Start Free Trial"
        case .trialAvailable:
            title = "This is part of a membership"
            message = "Start a membership to keep \(part)."
            button = "See Membership"
        case .trialUsed, .expired:
            title = "Your membership has ended"
            message = "Renew to keep \(part). \(saved)"
            button = "Renew Membership"
        case .paymentFailed:
            title = "Your last payment didn’t go through"
            message = "Your membership is on hold. \(saved)"
            button = "See Membership"
        case .paused:
            title = "Your membership is paused"
            message = "Resume it to keep \(part). \(saved)"
            button = "Resume Membership"
        }
    }
}
