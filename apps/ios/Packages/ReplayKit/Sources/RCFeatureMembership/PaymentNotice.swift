import Foundation
import Observation
import RCData
import RCDesign
import SwiftUI

/// The banner below the top bar when a payment failed (SY8, docs/native/analysis/02 §8.5). It leads to Membership, never
/// to a payment outside the store.
public struct PaymentNotice: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    private let memory = PaymentNoticeMemory.shared

    public init() {}

    public var body: some View {
        if let me = services.session.me, let issue = me.entitlement.paymentIssue, let text = Self.text(me.entitlement, issue) {
            let key = "\(me.user.ref) \(issue.accessEndsAt.timeIntervalSince1970)"
            // The last day and the end stay on the screen.
            let canHide = issue.state == .banner
            if !(canHide && memory.hidden == key) {
                RCBanner(
                    text, kind: .warn, style: .bar, action: (Self.button(me.entitlement, issue, services.purchases.isOpen), { open(me.entitlement, issue) }),
                    dismiss: canHide ? { @MainActor in hide(key) } : nil)
                    .accessibilityIdentifier("notice-payment")
            }
        }
    }

    private func hide(_ key: String) {
        memory.hidden = key
        toasts?.show(.undo("Hidden for this session. Membership shows the payment issue.") { memory.hidden = nil })
    }

    private func open(_ entitlement: Entitlement, _ issue: PaymentIssue) {
        if issue.state == .expired, entitlement.managedBy != .appStore, services.purchases.isOpen {
            navigator.showPaywall(.paymentFailed)
        } else {
            navigator.push(.membership)
        }
    }

    static func button(_ entitlement: Entitlement, _ issue: PaymentIssue, _ isOpen: Bool) -> String {
        issue.state == .expired && entitlement.managedBy != .appStore && isOpen ? "Renew Membership" : "See Membership"
    }

    static func text(_ entitlement: Entitlement, _ issue: PaymentIssue) -> String? {
        let day = issue.accessEndsAtLabel
        if entitlement.managedBy == .appStore {
            switch issue.state {
            case .banner, .lastDay: return "The App Store couldn’t take your last payment. You keep access until \(day)."
            case .expired: return "Your membership is on hold. Update your payment method in the App Store."
            case .unknown: return nil
            }
        }
        switch issue.state {
        case .banner: return "Your last payment failed. You keep access until \(day)."
        case .lastDay: return "Your last payment failed. Access ends \(day)."
        case .expired: return "Your membership ended on \(day) after the payment failed. Your saved games stay."
        case .unknown: return nil
        }
    }
}

/// What the person closed since the app started.
@MainActor @Observable
final class PaymentNoticeMemory {
    static let shared = PaymentNoticeMemory()
    var hidden: String?
}
