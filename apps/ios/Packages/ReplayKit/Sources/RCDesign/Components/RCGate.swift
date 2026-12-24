import SwiftUI

/// A first load that failed, in place of the screen's content. After "too many requests" the button comes back when the
/// wait is over. The words: `LoadFailure` of RCData.
public struct RCLoadFailure: View {
    private let title: String
    private let message: String
    private let isOffline: Bool
    private let wait: Duration?
    private let retry: @MainActor () async -> Void
    @State private var end: Date?

    public init(_ title: String, message: String, isOffline: Bool = false, wait: Duration? = nil, retry: @escaping @MainActor () async -> Void) {
        self.title = title
        self.message = message
        self.isOffline = isOffline
        self.wait = wait
        self.retry = retry
    }

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = end.map { max(0, $0.timeIntervalSince(context.date)) } ?? 0
            RCErrorState(
                title, message: left > 0 ? "\(message) Try again in \(RCCountdown.text(left))." : message,
                art: isOffline ? .offline : .error500, retry: left > 0 ? nil : retry)
        }
        .onChange(of: wait, initial: true) { _, wait in end = wait.map { Date.now.addingTimeInterval(Double($0.components.seconds)) } }
    }
}

/// The membership card in place of a member's screen (ARCHITECTURE R12). The words: `MemberGate` of RCData.
public struct RCMemberGate: View {
    private let title: String
    private let message: String
    private let button: String
    private let features: [String]
    private let action: @MainActor () -> Void

    public init(_ title: String, message: String, button: String, features: [String] = [], action: @escaping @MainActor () -> Void) {
        self.title = title
        self.message = message
        self.button = button
        self.features = features
        self.action = action
    }

    public var body: some View {
        RCCard(padding: .hero) {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                if RCArt.membership.isAvailable {
                    RCArt.membership.image.resizable().scaledToFit().frame(width: RCArt.membership.size, height: RCArt.membership.size)
                        .frame(maxWidth: .infinity).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: title).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    Text(verbatim: message).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
                if !features.isEmpty { RCFeatureList(features) }
                RCButton(button, size: .large, fills: true, action: action)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("member-gate")
    }
}
