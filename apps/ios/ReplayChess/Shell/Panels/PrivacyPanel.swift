import RCData
import RCDesign
import SwiftUI

/// The three answers to the question about analytics. There is no other kind of recording to ask for (ARCHITECTURE R32).
@MainActor
struct ConsentAnswers {
    let services: AppServices
    let toasts: RCToastCenter

    enum Answer { case acceptAll, reject, save(analytics: Bool) }

    /// Telemetry follows `prefs.device.consent` at once, and `ConsentSync` tells the server.
    func give(_ answer: Answer) {
        let (analytics, text) =
            switch answer {
            case .acceptAll: (true, "Analytics allowed")
            case .reject: (false, "Only essential")
            case .save(let analytics): (analytics, "Your choices are saved")
            }
        services.prefs.updateDevice {
            $0.consent = DevicePreferences.Consent(analytics: analytics, replay: false, decidedAt: services.clock.now)
        }
        toasts.show(text, kind: .success)
    }
}

/// What the app may record (`docs/native/analysis/11` §13).
struct PrivacyPanel: View {
    @Environment(AppModel.self) private var app
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var analytics = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text("Everything except essential is off until you switch it on. You can change this any time in Settings.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            VStack(spacing: 0) {
                RCRow("Essential", subtitle: "Sign-in, your board settings, keeping games in sync.") {
                } trailing: {
                    Text("Always on").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                }
                RCRule()
                RCSwitchRow("Analytics", note: "PostHog: which screens are used, so we fix the right things.", isOn: $analytics)
                    .accessibilityIdentifier("consent-analytics")
            }
            .padding(.horizontal, -RCSpacing.sheetPadding)
            VStack(spacing: RCSpacing.s8) {
                RCButton("Save Choices", fills: true) { answer(.save(analytics: analytics)) }
                EqualButtons {
                    RCButton("Reject Non-Essential", kind: .secondary, fills: true) { answer(.reject) }
                    RCButton("Accept All", kind: .secondary, fills: true) { answer(.acceptAll) }
                }
            }
            RCButton("Cookie Policy", kind: .text) { navigator.push(.legal(.cookies)) }
        }
        .onAppear { analytics = services.prefs.device.consent?.analytics ?? false }
    }

    private func answer(_ answer: ConsentAnswers.Answer) {
        ConsentAnswers(services: services, toasts: app.toasts).give(answer)
        navigator.dismiss()
    }
}

/// The question itself, once, above the tab bar of Home. It takes room from the screen instead of lying over it.
struct ConsentCard: View {
    @Environment(AppModel.self) private var app
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    /// The most it may take of the window.
    let maxHeight: CGFloat
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text("Help us fix the right things?").rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text("Analytics (PostHog) stays off unless you allow it.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                // The same weight for both answers.
                EqualButtons {
                    RCButton("Reject Non-Essential", kind: .secondary, fills: true) { answer(.reject) }
                    RCButton("Accept All", kind: .secondary, fills: true) { answer(.acceptAll) }
                }
                RCButton("Preferences", kind: .text) { navigator.present(.privacyChoices) }
            }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.cardPaddingCompact)
            .padding(.bottom, RCSpacing.s6)
            .frame(maxWidth: RCSize.readableMaxWidth + 2 * RCSpacing.screenMargin)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, maxHeight))
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay(alignment: .top) { RCRule(RCColor.borderStrong) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("consent-card")
    }

    private func answer(_ answer: ConsentAnswers.Answer) { ConsentAnswers(services: services, toasts: app.toasts).give(answer) }
}

/// Two buttons of the same width beside each other, or below each other where a label would not fit on one line.
struct EqualButtons<Buttons: View>: View {
    @ViewBuilder let buttons: Buttons

    var body: some View {
        ViewThatFits(in: .horizontal) {
            EqualColumns { buttons }
            VStack(spacing: RCSpacing.s8) { buttons }
        }
    }
}

/// Equal columns that report the width they need for one line in the widest one.
private struct EqualColumns: Layout {
    private let gap: CGFloat = RCSpacing.s8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let gaps = gap * CGFloat(max(0, subviews.count - 1))
        let needed = (sizes.map(\.width).max() ?? 0) * CGFloat(subviews.count) + gaps
        return CGSize(width: max(needed, proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 0), height: sizes.map(\.height).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let width = (bounds.width - gap * CGFloat(subviews.count - 1)) / CGFloat(subviews.count)
        for (i, view) in subviews.enumerated() {
            view.place(
                at: CGPoint(x: bounds.minX + CGFloat(i) * (width + gap), y: bounds.minY),
                proposal: ProposedViewSize(width: width, height: bounds.height))
        }
    }
}
