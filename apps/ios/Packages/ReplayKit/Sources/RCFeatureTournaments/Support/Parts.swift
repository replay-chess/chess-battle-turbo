import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Makes a screen's model once, with the app's services, and keeps it as long as the screen lives.
struct ScreenModel<Model, Content: View>: View {
    let make: @MainActor (AppServices, any Navigator) -> Model
    @ViewBuilder let content: (Model) -> Content
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var model: Model?

    var body: some View {
        ZStack {
            if let model { content(model) } else { Color.clear }
        }
        .onAppear { if model == nil { model = make(services, navigator) } }
    }
}

struct Overline: View {
    private let text: String
    private let color: Color
    init(_ text: String, color: Color = RCColor.textSoft) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Beside each other; below each other when the text is very large.
struct AdaptiveRow<Content: View>: View {
    var alignment = VerticalAlignment.center
    var spacing = RCSpacing.s8
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing)) : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
        layout { content }
    }
}

/// The bar with the main button at the bottom of a screen, above the tab bar or the home indicator.
struct ActionBar<Content: View>: View {
    var ground = RCColor.bg
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: RCSpacing.s8) { content }
            .frame(maxWidth: RCSize.readableMaxWidth)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s8)
            .frame(maxWidth: .infinity)
            .background { ground.ignoresSafeArea(edges: .bottom) }
            .overlay(alignment: .top) { RCRule() }
    }
}

/// "LIVE", "LOBBY", "FINISHED"
struct PhaseTag: View {
    let phase: TournamentPhase

    var body: some View {
        RCTag(ArenaCopy.pill(phase), tone: tone, size: .small)
    }

    private var tone: RCTone {
        switch phase {
        case .live, .finishing: .good
        case .lobby: .warn
        case .cancelled: .bad
        case .upcoming, .finished, .unknown: .neutral
        }
    }
}

/// "YOU’RE IN", with a lock when the arena is by invitation.
struct MineTag: View {
    let visibility: TournamentCard.Visibility

    var body: some View {
        HStack(spacing: RCSpacing.s4) {
            if visibility == .invite { RCIcon.privateTournament.scaled(size: RCSize.iconTag, weight: .regular) }
            Text("You’re in").rcTextStyle(RCType.tag)
        }
        .foregroundStyle(RCColor.good)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(visibility == .invite ? "You’re in, by invitation" : "You’re in")
    }
}

/// A green dot and "LIVE"; grey while the app is reconnecting.
struct LiveMark: View {
    var isLive = true

    var body: some View {
        HStack(spacing: RCSpacing.s6) {
            Circle().fill(isLive ? RCColor.good : RCColor.textDisabled).frame(width: RCSpacing.s6, height: RCSpacing.s6)
            Text("Live").rcTextStyle(RCType.tag).foregroundStyle(isLive ? RCColor.good : RCColor.textSoft)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isLive ? "Live" : "Reconnecting")
    }
}

/// A few faces, one over the edge of the next.
struct FaceRow: View {
    let people: [TournamentPerson]

    var body: some View {
        HStack(spacing: -RCSpacing.s8) {
            ForEach(Array(people.prefix(5).enumerated()), id: \.offset) { index, person in
                PersonAvatar(person: person, size: RCSize.avatarXS)
                    .overlay { Circle().strokeBorder(RCColor.surface, lineWidth: RCStroke.rule) }
                    .zIndex(Double(-index))
            }
        }
        .accessibilityHidden(true)
    }
}

struct PersonAvatar: View {
    let person: TournamentPerson
    var size = RCSize.avatarS

    var body: some View {
        RCAvatarView(person.displayName, seed: person.ref, url: person.avatarUrl.flatMap(URL.init(string:)), size: size)
            .accessibilityHidden(true)
    }
}

/// Names and values: beside each other in one line that wraps, like the web's lobby.
struct FactLine: View {
    struct Fact: Hashable {
        var name: String
        var value: String
    }

    let facts: [Fact]

    var body: some View {
        RCFlow {
            ForEach(facts, id: \.self) { fact in
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                    Overline(fact.name)
                    Text(verbatim: fact.value).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                }
                .padding(.trailing, RCSpacing.s8)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// What the app says to somebody without a membership. No price and no trial: the paywall asks the store for both.
enum MemberText {
    static func toJoin(_ reason: PaywallReason) -> String {
        switch reason {
        case .trialAvailable: "Joining an arena is part of the membership. Watching and results are open to everyone."
        case .trialUsed, .expired: "Your membership has ended. Renew it to join; watching and results stay open."
        case .paymentFailed: "Your last payment didn’t go through. Update your payment method to join."
        case .paused: "Your membership is paused. Resume it to join; watching and results stay open."
        }
    }

    static func button(_ reason: PaywallReason) -> String {
        switch reason {
        case .trialAvailable: "See Membership"
        case .trialUsed, .expired: "Renew to Join"
        case .paymentFailed: "Update Payment"
        case .paused: "Resume to Join"
        }
    }
}

/// A screen that did not load, with a way to try again.
struct LoadFailed: View {
    let error: APIError
    /// "The Tournament"
    let what: String
    let retry: @MainActor () async -> Void

    var body: some View {
        ScrollView {
            RCErrorState(
                error.isConnectivity ? "You’re Offline" : "\(what) Didn’t Load",
                message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side. Try again.",
                art: error.isConnectivity ? .offline : .error500, retry: retry)
        }
    }
}

/// An arena nobody can open with this link.
struct ArenaMissing: View {
    let isInvite: Bool
    @Environment(\.navigator) private var navigator

    var body: some View {
        ScrollView {
            RCEmptyState(
                isInvite ? "This Invite Doesn’t Lead Anywhere" : "Tournament Not Found",
                message: isInvite
                    ? "The tournament may have been cancelled, or the link was cut short. Ask the person who sent it for a fresh one."
                    : "It doesn’t exist, was cancelled, or is by invitation. If you were invited, open the link you were sent.",
                icon: .tournaments, art: .error404, primary: .init("Browse Tournaments") { navigator.replace(.tournaments()) },
                link: .init("Play a Game") { navigator.push(.play()) })
        }
        .accessibilityIdentifier("arena-missing")
    }
}

/// VoiceOver says a change that happens without a tap.
@MainActor
func announce(_ text: String) {
    guard !text.isEmpty else { return }
    AccessibilityNotification.Announcement(text).post()
}

extension View {
    /// The system's share sheet with a sentence and a link.
    @ViewBuilder
    func shareSheet(isPresented: Binding<Bool>, text: String, url: URL?) -> some View {
        #if canImport(UIKit)
        sheet(isPresented: isPresented) {
            if let url { ShareSheet(items: [text, url]).presentationDetents([.medium, .large]).ignoresSafeArea() }
        }
        #else
        self
        #endif
    }
}

#if canImport(UIKit)
private struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
