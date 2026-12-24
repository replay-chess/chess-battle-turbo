import RCBoard
import RCDesign
import SwiftUI

/// SY10: before the first question. Who writes the answers, what is sent and why. Nothing goes out before "Allow".
struct CoachConsent: View {
    let onAllow: @MainActor () -> Void
    let onDecline: @MainActor () -> Void
    let onPrivacy: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            HStack(alignment: .top, spacing: RCSpacing.s12) {
                RCCoachMark(size: RCSize.avatarM)
                Text("The coach’s answers are written by an AI model. We reach it through a company called OpenRouter.")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                fact("What is sent", "The position, the moves of the game, the engine’s evaluation and your question. Not your name or your email.")
                fact("Why", "So the coach can explain that position. We check every answer with a chess engine before you see it.")
                fact("Your choice", "You can change this at any time in Settings. Reviews work without the coach.")
            }
            VStack(spacing: RCSpacing.s8) {
                RCButton("Allow", size: .large, fills: true, action: onAllow).accessibilityIdentifier("coach-allow")
                RCButton("Not Now", kind: .secondary, size: .large, fills: true, action: onDecline).accessibilityIdentifier("coach-not-now")
                RCButton("Privacy Policy", kind: .text, action: onPrivacy)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func fact(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            Text(verbatim: text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
        }
    }
}
