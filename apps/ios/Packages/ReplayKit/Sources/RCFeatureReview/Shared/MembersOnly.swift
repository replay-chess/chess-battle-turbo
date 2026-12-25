import RCData
import RCDesign
import SwiftUI

/// What stands in place of a member's part: words for each reason, without a price and without a trial. Both come from the
/// store and are on the page the button opens (ARCHITECTURE R29).
struct MembersOnlyText: Equatable {
    var title: String
    var message: String
    var button: String

    init(_ reason: PaywallReason) {
        let saved = "Your games and reviews are saved."
        switch reason {
        case .trialAvailable:
            title = "Game Review is for members"
            message = "Every game you finish is graded move by move. The coach shows you the moments that decided it."
            button = "See Membership"
        case .trialUsed, .expired:
            title = "Your membership has ended"
            message = "Renew to review your games with the coach. \(saved)"
            button = "Renew Membership"
        case .paymentFailed:
            title = "Your last payment didn’t go through"
            message = "Update your payment method to go on reviewing. \(saved)"
            button = "Update Payment Method"
        case .paused:
            title = "Your membership is paused"
            message = "Resume it to review your games with the coach. \(saved)"
            button = "Resume Membership"
        }
    }
}

struct MembersOnly: View {
    let reason: PaywallReason
    @Environment(\.navigator) private var navigator

    var body: some View {
        let text = MembersOnlyText(reason)
        let art = reason == .trialAvailable ? RCArt.membership : .membershipEnded
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            art.image.resizable().scaledToFit().frame(width: 72, height: 72).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: text.title).rcTextStyle(RCType.paywallHead).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: text.message).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
            RCButton(text.button, size: .large, fills: true) { navigator.showPaywall(reason) }
        }
        .padding(RCSpacing.sheetPadding)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
            .frame(maxWidth: RCSize.readableMaxWidth)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("members-only")
    }
}

extension AppServices {
    /// Why this person sees no member part. Nil for a member, and before the session is known.
    var lockedReason: PaywallReason? {
        guard let me = session.me, !me.entitlement.member else { return nil }
        return me.entitlement.paywallReason
    }
}
