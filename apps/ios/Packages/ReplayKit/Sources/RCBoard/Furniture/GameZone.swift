import RCChess
import RCDesign
import SwiftUI

extension View {
    /// Words between the board and the controls grow with the text size, but the board keeps its place above them.
    func underBoard() -> some View { dynamicTypeSize(...DynamicTypeSize.accessibility1) }
}

/// Looking at the start position before the game (`05` §9.4): the ring, the seconds in large digits, and "I’m Ready".
public struct RCStudyZone: View {
    private let end: Date
    private let total: TimeInterval
    private let title: String
    private let note: String
    private let button: String
    private let isReady: Bool
    private let waiting: String
    private let onReady: @MainActor () -> Void

    /// `isReady`: the button was tapped; `waiting` takes its place ("Waiting for knightowl_88…").
    public init(
        until end: Date, total: TimeInterval = 30, title: String = "Study the position", note: String, button: String = "I’m Ready",
        isReady: Bool = false, waiting: String = "", onReady: @escaping @MainActor () -> Void
    ) {
        self.end = end
        self.total = total
        self.title = title
        self.note = note
        self.button = button
        self.isReady = isReady
        self.waiting = waiting
        self.onReady = onReady
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(alignment: .center, spacing: RCSpacing.s16) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
                    Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                RCCountdown(until: end, total: total, size: 40, digits: RCType.statNumber)
            }
            if isReady {
                HStack(spacing: RCSpacing.s8) {
                    RCSpinner()
                    Text(verbatim: waiting).rcTextStyle(RCType.body)
                }
                .foregroundStyle(RCColor.textSoft)
                .frame(maxWidth: .infinity, minHeight: RCSize.buttonLarge)
                .accessibilityElement(children: .combine)
            } else {
                RCButton(button, size: .large, fills: true, action: onReady)
            }
        }
        .padding(RCSpacing.s16)
        .underBoard()
    }
}

/// What happens under the board when it is not simply the game: "Opponent disconnected", "Reconnecting…", "Make your first
/// move" (`03` §13.2).
public struct RCGameZone: View {
    private let title: String
    private let note: String?
    private let end: (date: Date, total: TimeInterval)?
    private let isLoading: Bool
    private let isWarning: Bool
    private let button: RCReviewBar.Primary?

    /// `end`: an amber ring counts down to it. `isLoading`: a turning ring in its place, when nothing is known.
    public init(
        _ title: String, note: String? = nil, until end: (date: Date, total: TimeInterval)? = nil, isLoading: Bool = false,
        isWarning: Bool = true, button: RCReviewBar.Primary? = nil
    ) {
        self.title = title
        self.note = note
        self.end = end
        self.isLoading = isLoading
        self.isWarning = isWarning
        self.button = button
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(spacing: RCSpacing.s12) {
                if let end {
                    RCCountdown(until: end.date, total: end.total, color: isWarning ? RCColor.warn : RCColor.accent, digits: RCType.clock)
                } else if isLoading {
                    RCSpinner(size: 24).foregroundStyle(isWarning ? RCColor.warn : RCColor.textSoft).frame(width: 36, height: 36)
                }
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text).fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).fixedSize(horizontal: false, vertical: true) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let button {
                RCButton(button.title, icon: button.icon, fills: true, isLoading: button.isLoading, action: button.action)
                    .disabled(button.isDisabled)
            }
        }
        .padding(RCSpacing.s16)
        .underBoard()
    }
}

/// "Check · block, capture or move the king": one sentence under the board.
public struct RCStatusLine: View {
    private let text: String
    private let isUrgent: Bool
    public init(_ text: String, isUrgent: Bool = false) {
        self.text = text
        self.isUrgent = isUrgent
    }

    public var body: some View {
        Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(isUrgent ? RCColor.bad : RCColor.textSoft)
            .multilineTextAlignment(.center)
            // Never cut: the board above gives way instead.
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, RCSpacing.s16).padding(.vertical, RCSpacing.s8)
            .frame(maxWidth: .infinity)
            .underBoard()
    }
}

/// "Viewing 11.Bxb5+ · clock running" while an earlier position is on the board.
public struct RCViewingBar: View {
    private let text: String
    private let isFlashing: Bool
    private let onBack: @MainActor () -> Void

    /// `isFlashing`: a move arrived in the meantime.
    public init(_ text: String, isFlashing: Bool = false, onBack: @escaping @MainActor () -> Void) {
        self.text = text
        self.isFlashing = isFlashing
        self.onBack = onBack
    }

    public var body: some View {
        HStack(spacing: RCSpacing.s12) {
            if isFlashing { RCPulsingDot(RCColor.onAccent) }
            RCActionLine(spacing: RCSpacing.s12, rowSpacing: 0) {
                Text(verbatim: text).rcTextStyle(RCType.uiStrong).fixedSize(horizontal: false, vertical: true)
                    .padding(.vertical, RCSpacing.s6)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } actions: {
                Button(action: onBack) {
                    Text(verbatim: "Back to Live").rcTextStyle(RCType.buttonSecondary)
                        .padding(.horizontal, RCSpacing.buttonPaddingSecondary)
                        .frame(minHeight: RCSize.buttonSmall)
                        .overlay { Rectangle().strokeBorder(RCColor.onAccent.opacity(0.45), lineWidth: RCStroke.hairline) }
                        .frame(minHeight: RCSize.touchTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .underBoard()
        .foregroundStyle(RCColor.onAccent)
        .padding(.leading, RCSpacing.s16)
        .padding(.trailing, RCSpacing.s8)
        .background(RCColor.accent, ignoresSafeAreaEdges: [])
    }
}
