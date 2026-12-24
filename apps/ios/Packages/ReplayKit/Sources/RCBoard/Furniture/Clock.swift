import RCChess
import RCDesign
import SwiftUI

/// What a clock shows (`05` §9.3).
public enum RCClockFace: Hashable, Sendable {
    /// Neither clock has started.
    case idle(Milliseconds)
    /// The other side is to move.
    case waiting(Milliseconds)
    /// Counts down by itself until `Date`. It does not need to be drawn again.
    case running(until: Date)
    /// The game is over or the server froze it.
    case stopped(Milliseconds)
    /// A game without clocks: "–".
    case untimed
    /// "STUDY" while both sides look at the start position.
    case study
    /// The time is not known yet: keeps the place, shows nothing.
    case pending

    /// The end of a running clock from the values of a `Clocks`. `now`: the time on the clock that `Clocks.at` uses.
    public static func running(_ clocks: Clocks, _ side: Side, now: Milliseconds, date: Date = .now) -> RCClockFace {
        .running(until: date.addingTimeInterval(Double(clocks.rawRemaining(side, at: now)) / 1000))
    }

    func milliseconds(at date: Date) -> Milliseconds? {
        switch self {
        case .idle(let left), .waiting(let left), .stopped(let left): left
        case .running(let end): Milliseconds((end.timeIntervalSince(date) * 1000).rounded(.down))
        case .untimed, .study, .pending: nil
        }
    }
}

/// The moments when the text of a running clock changes: each second, each tenth below ten seconds, and the end.
struct ClockSchedule: TimelineSchedule {
    let end: Date

    func entries(from start: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        // Each picture is made 2 ms after the border, because the text rounds down.
        let after = 0.002
        var last: Date?
        return AnyIterator {
            guard let previous = last else {
                last = start
                return start
            }
            let left = end.timeIntervalSince(previous)
            guard left > 0 else { return nil }
            // The nearest border below what is left: whole seconds, or tenths under ten seconds. The half millisecond is for
            // the rounding of dates.
            let steps = left > 10 ? 1.0 : 10.0
            let border = (((left + after - 0.0005) * steps).rounded(.up) - 1) / steps
            last = end.addingTimeInterval(after - border)
            return last
        }
    }
}

/// A clock of a player bar: at least 84 wide, mono 20, and red, amber or brown when it runs.
public struct RCClock: View {
    private let face: RCClockFace
    private let label: String
    private let isCompact: Bool
    private let isNarrow: Bool

    /// `label`: "Your clock", "White’s clock". `isCompact`: on a stage of 620 or less. `isNarrow`: in a bar under 300 wide.
    public init(_ face: RCClockFace, label: String, isCompact: Bool = false, isNarrow: Bool = false) {
        self.face = face
        self.label = label
        self.isCompact = isCompact
        self.isNarrow = isNarrow
    }

    public var body: some View {
        if case .running(let end) = face {
            TimelineView(ClockSchedule(end: end)) { context in box(at: context.date) }.id(end)
        } else {
            box(at: .distantPast)
        }
    }

    private func box(at date: Date) -> some View {
        let left = face.milliseconds(at: date)
        let look = Look(face, left: left ?? 0)
        return Text(verbatim: text(left))
            .rcTextStyle(isCompact ? RCType.clockCompact : RCType.clock, capped: true)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(look.text)
            .padding(.horizontal, isNarrow ? RCSpacing.s6 : RCSpacing.buttonPaddingControl)
            .padding(.vertical, RCSpacing.s4)
            .frame(minWidth: isNarrow ? Self.narrowWidth : RCSize.clockMinWidth)
            .background(look.ground, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(look.border, lineWidth: RCStroke.hairline) }
            .rcAnimation(RCMotion.clockColor, value: look)
            .opacity(face == .pending ? 0 : 1)
            .accessibilityElement()
            .accessibilityLabel(label)
            .accessibilityValue(spoken(left))
            .accessibilityAddTraits(.updatesFrequently)
            .accessibilityHidden(face == .pending)
    }

    private static let narrowWidth: CGFloat = 64

    private func text(_ left: Milliseconds?) -> String {
        switch face {
        case .untimed: "–"
        case .study: "STUDY"
        case .pending: "–:––"
        default: ClockText.clock(left ?? 0)
        }
    }

    private func spoken(_ left: Milliseconds?) -> String {
        guard let left else { return face == .study ? "Study phase" : "No clock" }
        return Duration.milliseconds(max(0, left)).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
    }

    struct Look: Equatable {
        var ground = RCColor.surface
        var text = RCColor.text
        var border = RCColor.borderStrong

        init(_ face: RCClockFace, left: Milliseconds) {
            switch face {
            case .running:
                switch ClockText.tone(left, running: true) {
                case .red: (ground, text, border) = (RCColor.bad, RCColor.onStatus, RCColor.bad)
                case .amber: (ground, text, border) = (RCColor.warn, RCColor.onStatus, RCColor.warn)
                case .normal, .zero: (ground, text, border) = (RCColor.accent, RCColor.onAccent, RCColor.accent)
                }
            case .stopped where left <= 0: (text, border) = (RCColor.bad, RCColor.bad.opacity(0.5))
            case .waiting, .stopped: break
            case .idle, .untimed, .study, .pending: text = RCColor.textSoft
            }
        }
    }
}

/// Decides when the ten seconds alarm of the own clock sounds: once below 10 s, and again only after the clock was at 11 s.
public struct LowTimeAlarm: Hashable, Sendable {
    private var hasRung = false
    private static let rearm: Milliseconds = 1000

    public init() {}

    /// True once, when the running clock falls below ten seconds.
    public mutating func rings(_ left: Milliseconds, isRunning: Bool) -> Bool {
        if left >= ClockText.lowTime + Self.rearm { hasRung = false }
        guard isRunning, left > 0, ClockText.isLow(left), !hasRung else { return false }
        hasRung = true
        return true
    }
}
