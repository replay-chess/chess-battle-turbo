import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

// MARK: - Members only

enum TrainPlace { case hub, bank, session, weakness }

/// The screen for a member, the membership card for anybody else (R12).
struct MembersOnly<Content: View>: View {
    private let place: TrainPlace
    private let content: (AppServices) -> Content
    @Environment(\.services) private var services

    init(_ place: TrainPlace, @ViewBuilder content: @escaping (AppServices) -> Content) {
        self.place = place
        self.content = content
    }

    var body: some View {
        if let me = services.session.me {
            if me.entitlement.member {
                content(services).id(me.user.ref)
            } else {
                GatePage(place: place, reason: me.entitlement.paywallReason)
            }
        }
    }
}

/// A whole page for somebody who is not a member.
struct GatePage: View {
    let place: TrainPlace
    let reason: PaywallReason
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(spacing: 0) {
            // The runner has no bar of the shell.
            if place == .session { RCTopBar(.back(label: "Train") { navigator.pop() }) { EmptyView() } }
            ScrollView {
                GateContent(place: place, reason: reason)
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s8)
                    .trainColumn()
            }
        }
    }
}

/// The same inside a page that scrolls: the server said 402 before the session knew.
struct GateContent: View {
    let place: TrainPlace
    let reason: PaywallReason
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.cardGap) {
            if place == .hub {
                Text("Train").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            }
            let gate = MemberGate(reason, offer: offer, keep: "training")
            RCMemberGate(gate.title, message: gate.message, button: gate.button, features: reason == .trialAvailable ? features : []) {
                navigator.showPaywall(reason)
            }
            if place == .hub {
                RCCard("Open to you", padding: .none) {
                    RCStack {
                        RCRow("Openings", subtitle: "Every line, move by move", icon: .openingLines) { navigator.push(.openings) }
                        RCRow("Legends", subtitle: "Their games, positions and first lessons", icon: .leader) { navigator.push(.legends) }
                    }
                }
            }
        }
    }

    private var offer: String {
        switch place {
        case .hub, .session: "Your mistakes come back as puzzles on a schedule, until you find the right move every time."
        case .bank: "Every review adds the moments where a better move was there. Each one comes back until you find it."
        case .weakness: "See what costs you points compared with players of your rating, and drill exactly that."
        }
    }

    private var features: [String] {
        ["A Mistake Bank from your own games", "Puzzles by theme, at your level", "A Weakness Profile and drills"]
    }
}

// MARK: - Layout helpers

/// Two or three buttons side by side; one below the other when the text is very large.
struct ButtonRow<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        layout { content() }
    }
}

/// The one big button at the bottom of a screen, above the tab bar.
struct BottomBar<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var height = RCSize.reviewBar
    @Environment(\.screenActive) private var isActive

    var body: some View {
        VStack(spacing: RCSpacing.s8) { content() }
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s8)
            .background(RCColor.bg, ignoresSafeAreaEdges: [])
            .overlay(alignment: .top) { RCRule() }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            // The highest bar wins, also one of a screen further down in the stack. This one stands on the tab bar.
            .rcToastInset(isActive ? RCSize.tabBar + height : 0)
    }
}

/// "Too many starts. Try again in 4:59."
struct PauseLine: View {
    let text: String
    let end: Date

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = end.timeIntervalSince(context.date)
            if left > 0 { RCBanner("\(text) Try again in \(RCCountdown.text(left)).", kind: .warn) }
        }
    }
}

/// Label, value: a mono line of a card's head.
struct SectionLabel: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// As wide as a page of text gets, in the middle.
    func trainColumn() -> some View { frame(maxWidth: 620).frame(maxWidth: .infinity) }
}

// MARK: - Words

enum TrainText {
    static func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String { n == 1 ? one : many ?? one + "s" }

    /// Mistakes and blunders as the rest of the app names them.
    static func grade(_ judgement: MistakeJudgement) -> RCMoveGrade {
        switch judgement {
        case .inaccuracy: .inaccuracy
        case .miss: .miss
        case .blunder: .blunder
        case .mistake, .unknown: .mistake
        }
    }

    /// One short line for a toast.
    static func failure(_ error: APIError, _ fallback: String) -> String { error.isConnectivity ? "Needs a connection" : fallback }
}

/// Which training day it is: a day starts at 04:00 for most people. `packages/training/src/day.ts`.
enum TrainingDay {
    static func key(at now: Date, _ prefs: TrainToday.DayPrefs) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: prefs.timeZone) ?? .gmt
        var parts = calendar.dateComponents([.year, .month, .day, .hour], from: now)
        if let hour = parts.hour, hour < prefs.dayStartHour, let before = calendar.date(byAdding: .day, value: -1, to: now) {
            parts = calendar.dateComponents([.year, .month, .day], from: before)
        }
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
