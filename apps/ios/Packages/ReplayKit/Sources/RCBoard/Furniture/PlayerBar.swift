import RCChess
import RCDesign
import SwiftUI

/// Who sits on one side of the board.
public struct RCPlayer: Hashable, Sendable {
    public var name: String
    /// Written as it is shown: "1184", "1184?" while provisional, "≈1400" for a bot.
    public var rating: String?
    public var avatar: URL?
    /// The reference id; decides the avatar's colours.
    public var seed: String?
    public var look: RCAvatarView.Look
    /// Stands in the avatar instead of the first letters of the name: "?" for a place that nobody has taken yet.
    public var initials: String?

    public init(
        _ name: String, rating: String? = nil, avatar: URL? = nil, seed: String? = nil, look: RCAvatarView.Look = .person,
        initials: String? = nil
    ) {
        self.name = name
        self.rating = rating
        self.avatar = avatar
        self.seed = seed
        self.look = look
        self.initials = initials
    }
}

/// The line under a player's name.
public struct RCPlayerNote: Hashable, Sendable {
    public var text: String
    /// Amber: "Low time", "Disconnected".
    public var isWarning: Bool
    /// A dot that fades in and out before the text: "Thinking".
    public var pulses: Bool

    public init(_ text: String, isWarning: Bool = false, pulses: Bool = false) {
        self.text = text
        self.isWarning = isWarning
        self.pulses = pulses
    }
}

/// The tag in a player's bar after the game.
public enum RCPlayerOutcome: Sendable {
    case won, lost, draw

    var title: String {
        switch self {
        case .won: "Won"
        case .lost: "Lost"
        case .draw: "Draw"
        }
    }

    var tone: RCTone {
        switch self {
        case .won: .good
        case .lost: .bad
        case .draw: .neutral
        }
    }
}

/// Someone who lost the connection, and until when the game waits.
public struct RCPlayerAway: Hashable, Sendable {
    public var end: Date
    public var total: TimeInterval
    public init(until end: Date, total: TimeInterval = 30) {
        self.end = end
        self.total = total
    }
}

/// One player beside the board, 44 high, 40 on a short stage (`05` §9.2).
public struct RCPlayerBar<Accessory: View>: View {
    private let player: RCPlayer
    private let note: RCPlayerNote?
    private let outcome: RCPlayerOutcome?
    private let away: RCPlayerAway?
    private let isDimmed: Bool
    private let isToMove: Bool
    private let clock: RCClockFace?
    private let clockLabel: String
    private let boardEdge: VerticalEdge
    private let isCompact: Bool
    private let accessory: Accessory
    @State private var width: CGFloat = RCSize.minBoard * 2

    /// `boardEdge`: the side on which the board lies: `.bottom` for the bar above it. `accessory`: stands before the clock,
    /// for example `RCEvalBar`.
    public init(
        _ player: RCPlayer, note: RCPlayerNote? = nil, outcome: RCPlayerOutcome? = nil, away: RCPlayerAway? = nil, isDimmed: Bool = false,
        isToMove: Bool = false, clock: RCClockFace? = nil, clockLabel: String? = nil, boardEdge: VerticalEdge, isCompact: Bool = false,
        @ViewBuilder accessory: () -> Accessory = { EmptyView() }
    ) {
        self.player = player
        self.note = note
        self.outcome = outcome
        self.away = away
        self.isDimmed = isDimmed || away != nil
        self.isToMove = isToMove
        self.clock = clock
        self.clockLabel = clockLabel ?? "\(player.name)’s clock"
        self.boardEdge = boardEdge
        self.isCompact = isCompact
        self.accessory = accessory()
    }

    /// Below this the avatar and the result go and the clock shrinks.
    private static var narrow: CGFloat { 300 }

    public var body: some View {
        let isNarrow = width < Self.narrow
        HStack(spacing: RCSpacing.sheetGap) {
            HStack(spacing: RCSpacing.sheetGap) {
                if !isNarrow {
                    RCAvatarView(player.initials ?? player.name, seed: player.seed ?? player.name, url: player.avatar, size: RCSize.avatarS, look: player.look)
                        .accessibilityHidden(true)
                }
                who
            }
            .opacity(isDimmed ? RCOpacity.disconnected : 1)
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if let away { RCAwayChip(away.end, total: away.total) }
            accessory
            if let outcome, !isNarrow { RCTag(outcome.title, tone: outcome.tone) }
            if let clock { RCClock(clock, label: clockLabel, isCompact: isCompact, isNarrow: isNarrow) }
        }
        .padding(.horizontal, RCSpacing.s12)
        .frame(minHeight: isCompact ? RCSize.playerBarCompact : RCSize.playerBar)
        .overlay(alignment: boardEdge == .bottom ? .bottom : .top) {
            if isToMove { RCColor.accent.frame(height: RCStroke.rule) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(boardEdge == .bottom ? "player-top" : "player-bottom")
    }

    private var who: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                Text(verbatim: player.name).rcTextStyle(RCType.buttonSecondary, capped: true).foregroundStyle(RCColor.text).truncationMode(.tail)
                if let rating = player.rating {
                    // The name gives way before the rating.
                    Text(verbatim: rating).rcTextStyle(RCType.rating, capped: true).foregroundStyle(RCColor.textSoft).layoutPriority(1)
                }
            }
            if let note {
                HStack(spacing: RCSpacing.s6) {
                    if note.pulses { RCPulsingDot(note.isWarning ? RCColor.warn : RCColor.textSoft) }
                    Text(verbatim: note.text).rcTextStyle(RCType.rating, capped: true)
                        .foregroundStyle(note.isWarning ? RCColor.warn : RCColor.textSoft)
                }
            }
        }
        .lineLimit(1)
    }
}

/// The bar while the game loads.
public struct RCPlayerBarSkeleton: View {
    private let isCompact: Bool
    public init(isCompact: Bool = false) { self.isCompact = isCompact }

    public var body: some View {
        HStack(spacing: RCSpacing.sheetGap) {
            RCSkeleton(width: RCSize.avatarS, height: RCSize.avatarS, isCircle: true)
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                RCSkeleton(width: 120, height: 12)
                RCSkeleton(width: 72, height: 10)
            }
            Spacer(minLength: 0)
            RCSkeleton(width: RCSize.clockMinWidth, height: 32)
        }
        .padding(.horizontal, RCSpacing.s12)
        .frame(minHeight: isCompact ? RCSize.playerBarCompact : RCSize.playerBar)
        .accessibilityHidden(true)
    }
}

/// "0:24" in an amber ring: how long the game waits for a player who is gone.
struct RCAwayChip: View {
    let end: Date
    let total: TimeInterval

    init(_ end: Date, total: TimeInterval) {
        self.end = end
        self.total = total
    }

    var body: some View {
        RCCountdown(until: end, total: total, size: RCSize.ringChip, color: RCColor.warn, digits: RCType.rating, gap: RCSpacing.s6)
            .padding(RCSpacing.s2)
            .padding(.trailing, RCSpacing.s6)
            .overlay { Rectangle().strokeBorder(RCColor.warn.opacity(0.45), lineWidth: RCStroke.hairline) }
    }
}

/// A dot of 7 that fades in and out.
struct RCPulsingDot: View {
    let color: Color
    @State private var isFaint = false
    @Environment(\.rcReduceMotion) private var reduceMotion

    init(_ color: Color) { self.color = color }

    var body: some View {
        Circle().fill(color).frame(width: 7, height: 7)
            .opacity(isFaint ? RCMotion.pulse.fromOpacity : 1)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: RCMotion.pulse.duration / 2).repeatForever(autoreverses: true)) { isFaint = true }
            }
            .accessibilityHidden(true)
    }
}
