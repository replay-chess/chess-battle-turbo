import SwiftUI

/// A bar that fills, 4 high (2 for thin ones).
public struct RCProgressBar: View {
    private let share: Double
    private let height: CGFloat
    private let label: String
    @Environment(\.rcReduceMotion) private var reduceMotion

    /// `share` 0 to 1. `label`: "Import", "14 of 20 games".
    public init(_ share: Double, height: CGFloat = RCSize.progress, label: String) {
        self.share = min(max(share, 0), 1)
        self.height = height
        self.label = label
    }

    public var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                RCColor.border
                RCColor.accent.frame(width: proxy.size.width * share)
            }
        }
        .frame(height: height)
        .animation(RCMotion.progress.animation(reduceMotion: reduceMotion), value: share)
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityValue("\(Int((share * 100).rounded())) percent")
        .accessibilityAddTraits(.updatesFrequently)
    }
}

/// Won, drawn, lost as shares of one bar, 8 high.
public struct RCStackedBar: View {
    private let parts: [(count: Int, color: Color)]
    private let label: String

    public init(good: Int, neutral: Int, bad: Int, label: String) {
        parts = [(good, RCColor.good), (neutral, RCColor.textMuted), (bad, RCColor.bad)].filter { $0.0 > 0 }
        self.label = label
    }

    public var body: some View {
        let total = max(1, parts.map(\.count).reduce(0, +))
        GeometryReader { proxy in
            // One point between two parts belongs to the gap, so colours that look alike stay apart.
            let width = proxy.size.width - CGFloat(max(0, parts.count - 1)) * RCStroke.hairline
            HStack(spacing: RCStroke.hairline) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    part.color.frame(width: max(0, width) * CGFloat(part.count) / CGFloat(total))
                }
            }
        }
        .frame(height: RCSpacing.s8)
        .background(RCColor.border, ignoresSafeAreaEdges: [])
        .accessibilityElement()
        .accessibilityLabel(label)
    }
}

/// Where a person is in a flow of steps: segments 3 high (`05` §10.4).
public struct RCStepProgress: View {
    private let step: Int
    private let count: Int

    /// `step` counts from 1.
    public init(step: Int, of count: Int) {
        self.step = step
        self.count = count
    }

    public var body: some View {
        HStack(spacing: RCSpacing.s4) {
            ForEach(1...max(1, count), id: \.self) { ($0 <= step ? RCColor.accent : RCColor.border).frame(height: 3) }
        }
        .accessibilityElement()
        .accessibilityLabel("Step \(step) of \(count)")
    }
}

/// The thin line at the top of a screen that loads longer than 200 ms.
public struct RCRouteProgress: View {
    private let isActive: Bool
    @State private var isShown = false
    @Environment(\.rcReduceMotion) private var reduceMotion

    public init(isActive: Bool) { self.isActive = isActive }

    public var body: some View {
        ZStack(alignment: .leading) {
            if isShown {
                TimelineView(.animation(paused: reduceMotion)) { context in
                    let time = context.date.timeIntervalSinceReferenceDate / RCMotion.routeProgress.duration
                    let part = time.truncatingRemainder(dividingBy: 1)
                    // 82 % of the width by 70 % of the time, slower and slower, then the rest.
                    let share = part < 0.7 ? 0.82 * (1 - pow(1 - part / 0.7, 3)) : 0.82 + 0.18 * (part - 0.7) / 0.3
                    GeometryReader { proxy in
                        RCColor.accent.frame(width: proxy.size.width * (reduceMotion ? 0.82 : share))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: RCStroke.rule)
        .task(id: isActive) {
            guard isActive else { return isShown = false }
            try? await Task.sleep(for: .seconds(RCMotion.routeProgress.delay))
            if !Task.isCancelled { isShown = true }
        }
        .accessibilityHidden(true)
    }
}

/// A ring from 12 o'clock with any share of it filled (`05` §9.4): radius 15 and stroke 3 in a box of 36.
public struct RCRing<Content: View>: View {
    private let share: Double
    private let size: CGFloat
    private let color: Color
    private let content: Content

    public init(share: Double, size: CGFloat, color: Color = RCColor.accent, @ViewBuilder content: () -> Content = { EmptyView() }) {
        self.share = min(max(share, 0), 1)
        self.size = size
        self.color = color
        self.content = content()
    }

    public var body: some View {
        let width = size * 3 / 36
        ZStack {
            Circle().inset(by: size * 1.5 / 36).strokeBorder(RCColor.border, lineWidth: width)
            Circle().inset(by: size * 3 / 36)
                .trim(from: 0, to: share)
                .stroke(color, lineWidth: width)
                .rotationEffect(.degrees(-90))
            content
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A countdown that runs by itself until `end`: a ring, and "0:30" beside it when `showsDigits`. The last five seconds are
/// red and beat. `RCCountdown.text` makes the same words for other places.
public struct RCCountdown: View {
    private let end: Date
    private let total: TimeInterval
    private let size: CGFloat
    private let color: Color
    private let digits: RCTextStyle?
    private let gap: CGFloat
    private let isUrgent: Bool
    @Environment(\.rcReduceMotion) private var reduceMotion

    /// `total`: the length of the whole countdown, for the ring. `digits` nil: only the ring. `isUrgent` false: something
    /// good is about to start, so the last seconds do not turn red.
    public init(
        until end: Date, total: TimeInterval, size: CGFloat = 36, color: Color = RCColor.accent, digits: RCTextStyle? = RCType.clock,
        gap: CGFloat = RCSpacing.sheetGap, isUrgent: Bool = true
    ) {
        self.isUrgent = isUrgent
        self.end = end
        self.total = total
        self.size = size
        self.color = color
        self.digits = digits
        self.gap = gap
    }

    public var body: some View {
        // The ring moves 0.3 % of its length per tick at most; 30 a second is smooth for any countdown of ten seconds or more.
        TimelineView(.animation(minimumInterval: reduceMotion ? 0.25 : 1 / 30)) { context in
            let left = max(0, end.timeIntervalSince(context.date))
            let isLast = isUrgent && left <= Self.lastSeconds
            HStack(spacing: gap) {
                if !reduceMotion || digits == nil {
                    RCRing(share: left / max(total, 0.1), size: size, color: isLast ? RCColor.bad : color)
                }
                if let digits {
                    Text(verbatim: Self.text(left))
                        .rcTextStyle(digits, capped: true)
                        .lineLimit(1).fixedSize()
                        .foregroundStyle(isLast ? RCColor.bad : RCColor.text)
                        .scaleEffect(beat(left))
                }
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Text(end, style: .timer))
        .accessibilityAddTraits(.updatesFrequently)
    }

    static let lastSeconds = 5.0

    /// 1, 1.08, 1 in each of the last five seconds.
    private func beat(_ left: TimeInterval) -> CGFloat {
        guard !reduceMotion, left > 0, left <= Self.lastSeconds else { return 1 }
        let part = 1 - left.truncatingRemainder(dividingBy: 1)
        return 1 + (RCMotion.countdownBeat.fromScale - 1) * sin(part * .pi)
    }

    /// "0:30", "1:05": whole seconds, rounded up.
    public nonisolated static func text(_ seconds: TimeInterval) -> String {
        let whole = Int(max(0, seconds).rounded(.up))
        return "\(whole / 60):\(whole % 60 < 10 ? "0" : "")\(whole % 60)"
    }
}
