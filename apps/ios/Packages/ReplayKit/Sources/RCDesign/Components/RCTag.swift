import SwiftUI

/// Meaning of a coloured element. The colour is never the only sign: there is always a word or an icon.
public enum RCTone: CaseIterable, Sendable {
    case neutral, good, warn, bad
    /// Accent ground: "New", "You".
    case ink

    var text: Color {
        switch self {
        case .neutral: RCColor.textSoft
        case .good: RCColor.good
        case .warn: RCColor.warn
        case .bad: RCColor.bad
        case .ink: RCColor.onAccent
        }
    }

    var border: Color {
        switch self {
        case .neutral: RCColor.borderStrong
        case .good: RCColor.goodBorder
        case .warn: RCColor.warnBorder
        case .bad: RCColor.badBorder
        case .ink: RCColor.accent
        }
    }

    /// Of a banner or a tinted tag.
    var ground: Color {
        switch self {
        case .neutral: RCColor.surface
        case .good: RCColor.goodBackground
        case .warn: RCColor.warnBackground
        case .bad: RCColor.badBackground
        case .ink: RCColor.accent
        }
    }
}

/// A small label in capitals (`05` §10): "Rated", "Won", "Offline".
public struct RCTag: View {
    public enum Size: CaseIterable, Sendable {
        case small, medium
        /// 28 high on a tinted ground.
        case tint
        /// 28 high, a number with its unit in normal case.
        case metric
    }

    private let title: String
    private let tone: RCTone
    private let size: Size
    private let icon: RCIcon?

    public init(_ title: String, tone: RCTone = .neutral, size: Size = .small, icon: RCIcon? = nil) {
        self.title = title
        self.tone = tone
        self.size = size
        self.icon = icon
    }

    public var body: some View {
        HStack(spacing: RCSpacing.s4) {
            if let icon { icon.view(size: RCSize.iconTag, weight: .bold) }
            Text(verbatim: title).rcTextStyle(style, capped: true).lineLimit(1)
                // The tracking after the last letter would push the word to the left.
                .padding(.trailing, style.tracking > 0 ? -style.size * style.tracking : 0)
        }
        .foregroundStyle(tone.text)
        .padding(.horizontal, isTall ? RCSpacing.buttonPaddingControl : size == .small ? RCSpacing.s6 : RCSpacing.s8)
        .padding(.vertical, isTall ? 0 : RCSpacing.s2)
        .frame(minHeight: isTall ? RCSize.tagMinHeightTint : nil)
        .background(size == .tint || tone == .ink ? tone.ground : .clear, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(tone.border, lineWidth: RCStroke.hairline) }
        .fixedSize()
        .accessibilityElement(children: .combine)
    }

    private var isTall: Bool { size == .tint || size == .metric }

    private var style: RCTextStyle {
        switch size {
        case .small, .tint: RCType.tag
        case .medium: RCType.tagMedium
        case .metric: RCType.rating
        }
    }
}

/// A count in a pill, "99+" at most. The only round corners beside circles.
public struct RCCountBadge: View {
    private let count: Int
    private let isNeutral: Bool

    public init(_ count: Int, isNeutral: Bool = false) {
        self.count = count
        self.isNeutral = isNeutral
    }

    public var body: some View {
        if count > 0 {
            Text(verbatim: count > 99 ? "99+" : "\(count)")
                .font(RCType.tag.fixedFont())
                .monospacedDigit()
                .foregroundStyle(isNeutral ? RCColor.textSoft : RCColor.onAccent)
                .padding(.horizontal, RCSpacing.s4)
                .frame(minWidth: RCSize.countBadge, minHeight: RCSize.countBadge)
                .background(isNeutral ? RCColor.fill : RCColor.accent, in: .capsule)
                .fixedSize()
        }
    }
}

/// "Offline" while there is no connection, then "Back online" for a moment (`05` §9.7). It stands in the top bar of a
/// tab's first screen.
public struct RCOfflineChip: View {
    private let isOffline: Bool
    @State private var showsReturn = false
    @Environment(\.rcReduceMotion) private var reduceMotion

    public init(isOffline: Bool) { self.isOffline = isOffline }

    public var body: some View {
        ZStack {
            if isOffline {
                RCTag("Offline", tone: .warn, size: .tint, icon: .offline)
            } else if showsReturn {
                RCTag("Back online", tone: .good, size: .tint, icon: .online)
            }
        }
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: isOffline)
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: showsReturn)
        .onChange(of: isOffline) {
            showsReturn = !isOffline
            AccessibilityNotification.Announcement(isOffline ? "Offline" : "Back online").post()
        }
        .task(id: showsReturn) {
            guard showsReturn else { return }
            try? await Task.sleep(for: .seconds(Self.returnTime))
            if !Task.isCancelled { showsReturn = false }
        }
    }

    private static let returnTime = 3.0
}
