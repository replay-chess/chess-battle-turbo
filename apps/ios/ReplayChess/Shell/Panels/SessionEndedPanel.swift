import RCData
import RCDesign
import SwiftUI

/// Where the person was when the session ended by itself.
struct EndedSession: Equatable {
    /// Whose session it was: the way back is only for them.
    var ref: String?
    var route: AppRoute?

    var isGame: Bool { if case .game = route { true } else { false } }
    /// "Mistake Bank". Not for a game: the text speaks of it.
    var title: String? { isGame ? nil : route?.traits.title }
}

/// "You've Been Signed Out" above the sign-in screen (`docs/native/analysis/02` §2.4). Only its two buttons end it.
struct SessionEndedPanel: View {
    let ended: EndedSession
    let again: @MainActor () -> Void
    let other: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            PanelIcon(icon: .movesLocked)
            Text("You’ve Been Signed Out").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(
                ended.isGame
                    ? "Your session ended, and your game goes on. Sign in to get back to the board."
                    : "Your session expired. Sign in to continue where you left off.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if let title = ended.title {
                Text(verbatim: "Returns to \(title)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
            VStack(spacing: RCSpacing.s8) {
                RCButton("Sign In Again", size: .large, fills: true, action: again)
                RCButton("Use a Different Account", kind: .text, action: other)
            }
            .padding(.top, RCSpacing.s4)
        }
        .padding(.top, RCSpacing.s12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("session-ended")
    }
}

/// The icon in a circle at the top of a panel that asks something.
struct PanelIcon: View {
    let icon: RCIcon
    var body: some View {
        icon.view(size: RCSize.iconControlBar)
            .foregroundStyle(RCColor.text)
            .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
            .background(RCColor.fill, in: .circle)
            .overlay { Circle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            .accessibilityHidden(true)
    }
}
