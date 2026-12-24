import SwiftUI

/// One rating after a rated game.
public struct RCRatingPoint: Hashable, Sendable {
    public let date: Date
    public let rating: Int
    public init(date: Date, rating: Int) {
        self.date = date
        self.rating = rating
    }
}

/// Where the points of a rating history are drawn (a port of `chartPoints` in the web's profile model).
struct RCRatingPlot {
    let points: [RCRatingPoint]
    let places: [CGPoint]
    /// The highest rating; the latest one when it was reached more than once.
    let peak: Int?

    init(_ input: [RCRatingPoint], in size: CGSize, inset: CGFloat = 8) {
        // Of two points at the same instant the later one counts.
        var kept: [RCRatingPoint] = []
        for point in input.sorted(by: { $0.date < $1.date }) {
            if kept.last?.date == point.date { kept[kept.count - 1] = point } else { kept.append(point) }
        }
        points = kept
        guard let first = kept.first, let last = kept.last, let low = kept.map(\.rating).min(), let high = kept.map(\.rating).max() else {
            (places, peak) = ([], nil)
            return
        }
        let time = last.date.timeIntervalSince(first.date)
        places = kept.map { point in
            CGPoint(
                x: time == 0 ? size.width / 2 : inset + point.date.timeIntervalSince(first.date) / time * (size.width - 2 * inset),
                y: high == low
                    ? size.height / 2 : inset + (1 - CGFloat(point.rating - low) / CGFloat(high - low)) * (size.height - 2 * inset))
        }
        peak = kept.lastIndex { $0.rating == high }
    }

    /// The point nearest to a finger.
    func nearest(to x: CGFloat) -> Int? { places.indices.min { abs(places[$0].x - x) < abs(places[$1].x - x) } }
}

/// The rating over time (`11` §10.3), 104 high. A finger on it reads any point. With fewer than two points a dashed frame
/// says what is missing.
public struct RCRatingChart: View {
    private let points: [RCRatingPoint]
    private let label: String
    private let emptyText: String
    @State private var picked: Int?
    @Environment(\.rcHaptic) private var haptic

    public static var height: CGFloat { 104 }

    /// `label`: the sentence that the server sends for screen readers.
    public init(_ points: [RCRatingPoint], label: String, emptyText: String = "Play 5 rated games to see your rating trend") {
        self.points = points
        self.label = label
        self.emptyText = emptyText
    }

    public var body: some View {
        if points.count < 2 {
            Text(verbatim: emptyText).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                .padding(.horizontal, RCSpacing.s16)
                .frame(maxWidth: .infinity, minHeight: Self.height)
                .overlay {
                    Rectangle().strokeBorder(RCColor.borderDashed, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4]))
                }
        } else {
            GeometryReader { proxy in
                let plot = RCRatingPlot(points, in: proxy.size)
                ZStack(alignment: .topLeading) {
                    drawing(plot, in: proxy.size)
                    if let picked, plot.points.indices.contains(picked) { reading(plot, picked, in: proxy.size) }
                }
                .rcSideTouch(rests: true, onTouch: { pick(plot.nearest(to: $0)) }, onEnd: { pick(nil) })
            }
            .frame(height: Self.height)
            .accessibilityElement()
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isImage)
        }
    }

    private func drawing(_ plot: RCRatingPlot, in size: CGSize) -> some View {
        let line = Path { $0.addLines(plot.places) }
        let area = Path { path in
            guard let first = plot.places.first, let last = plot.places.last else { return }
            path.addLines([CGPoint(x: first.x, y: size.height)] + plot.places + [CGPoint(x: last.x, y: size.height)])
            path.closeSubpath()
        }
        return ZStack {
            area.fill(RCColor.accent.opacity(0.06))
            line.stroke(RCColor.accent, style: StrokeStyle(lineWidth: 1.75, lineCap: .round, lineJoin: .round))
            if let peak = plot.peak { dot(at: plot.places[peak]) }
        }
    }

    private func dot(at place: CGPoint) -> some View {
        Circle().fill(RCColor.accent).frame(width: 7, height: 7)
            .padding(RCStroke.rule).background(RCColor.surface, in: .circle)
            .position(place)
    }

    private func reading(_ plot: RCRatingPlot, _ i: Int, in size: CGSize) -> some View {
        let point = plot.points[i]
        let place = plot.places[i]
        return ZStack(alignment: .topLeading) {
            RCColor.textSoft.frame(width: RCStroke.hairline, height: size.height).position(x: place.x, y: size.height / 2)
            dot(at: place)
            Text(verbatim: "\(point.rating) · \(point.date.formatted(.dateTime.day().month(.abbreviated)))")
                .rcTextStyle(RCType.axis, capped: true)
                .foregroundStyle(RCColor.onAccent)
                .padding(.horizontal, RCSpacing.s6).padding(.vertical, RCSpacing.s4)
                .background(RCColor.accent, ignoresSafeAreaEdges: [])
                .fixedSize()
                .alignmentGuide(.leading) { box in -min(max(place.x - box.width / 2, 0), size.width - box.width) }
                .alignmentGuide(.top) { box in box.height + RCSpacing.s4 }
        }
    }

    private func pick(_ next: Int?) {
        guard next != picked else { return }
        if next != nil { haptic(.valueStep) }
        picked = next
    }
}

/// The evaluation of a whole game (`05` §9.6), 72 high: the viewer's side is up. A finger jumps to a move, with a tick of
/// the phone for each ply.
public struct RCEvalGraph: View {
    public struct Mark: Hashable, Sendable {
        public let ply: Int
        public let grade: RCMoveGrade
        public init(ply: Int, grade: RCMoveGrade) {
            self.ply = ply
            self.grade = grade
        }
        /// The grades that get a tick.
        public static let shown: Set<RCMoveGrade> = [.brilliant, .inaccuracy, .mistake, .miss, .blunder]
    }

    private let shares: [Double]
    private let total: Int
    private let marks: [Mark]
    private let current: Int?
    private let startLabel: String
    private let endLabel: String
    private let label: String
    private let spoken: (Int) -> String
    private let onJump: (@MainActor (Int) -> Void)?
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.displayScale) private var scale

    /// `shares`: the viewer's winning chance, 0 to 100, at each position that is graded, the start position first.
    /// `total`: plies of the game. `current`: the ply on the board, counted from 0; nil hides the line. `spoken`: "19.Qd2,
    /// Blunder" for VoiceOver.
    public init(
        shares: [Double], total: Int, marks: [Mark] = [], current: Int? = nil, startLabel: String = "Move 1", endLabel: String = "End",
        label: String = "Evaluation graph. Ticks mark your errors.", spoken: @escaping (Int) -> String = { "Move \($0 / 2 + 1)" },
        onJump: (@MainActor (Int) -> Void)? = nil
    ) {
        self.shares = shares
        self.total = total
        self.marks = marks
        self.current = current
        self.startLabel = startLabel
        self.endLabel = endLabel
        self.label = label
        self.spoken = spoken
        self.onJump = onJump
    }

    public var body: some View {
        VStack(spacing: RCSpacing.s6) {
            GeometryReader { proxy in
                drawing(in: proxy.size)
                    .rcSideTouch(onTouch: { jump(to: $0, in: proxy.size.width) })
                    .allowsHitTesting(onJump != nil)
            }
            .frame(height: RCBoardTokens.evalGraphHeight)
            .background(RCColor.bg, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            HStack {
                Text(verbatim: startLabel)
                Spacer()
                Text(verbatim: endLabel)
            }
            .rcTextStyle(RCType.axis)
            .foregroundStyle(RCColor.textSoft)
            .accessibilityHidden(true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(current.map(spoken) ?? "")
        .accessibilityAdjustableAction { direction in
            let now = current ?? -1
            jump(to: direction == .increment ? now + 1 : now - 1)
        }
    }

    private var graded: Int { max(0, min(shares.count - 1, total)) }

    nonisolated static func x(_ position: Int, total: Int, width: CGFloat) -> CGFloat {
        total > 0 ? CGFloat(min(max(position, 0), total)) / CGFloat(total) * width : 0
    }

    /// The ply whose move leads to the position nearest to `x`.
    nonisolated static func ply(at x: CGFloat, total: Int, width: CGFloat) -> Int {
        Int((x / max(width, 1) * CGFloat(total)).rounded()) - 1
    }

    private func drawing(in size: CGSize) -> some View {
        let places = shares.prefix(total + 1).enumerated().map { i, share in
            CGPoint(x: Self.x(i, total: total, width: size.width), y: size.height * (1 - min(max(share, 0), 100) / 100))
        }
        return Canvas { context, _ in
            let middle = CGRect(x: 0, y: snap(size.height / 2 - RCStroke.hairline / 2), width: size.width, height: RCStroke.hairline)
            context.fill(Path(middle), with: .color(RCColor.text.opacity(0.2)))
            if let last = places.last {
                var area = Path()
                area.addLines([CGPoint(x: 0, y: size.height)] + places + [CGPoint(x: last.x, y: size.height)])
                area.closeSubpath()
                context.fill(area, with: .color(RCColor.accentArea))
                var line = Path()
                line.addLines(places)
                context.stroke(line, with: .color(RCColor.accent), style: StrokeStyle(lineWidth: 1.5, lineJoin: .round))
            }
            for mark in marks where Mark.shown.contains(mark.grade) {
                let x = min(max(Self.x(mark.ply + 1, total: total, width: size.width) - RCStroke.rule / 2, 0), size.width - RCStroke.rule)
                context.fill(Path(CGRect(x: snap(x), y: 0, width: RCStroke.rule, height: size.height)), with: .color(mark.grade.color.color))
            }
            if let current, current >= 0 {
                let half = RCStroke.hairline / 2
                let x = snap(min(max(Self.x(current + 1, total: total, width: size.width) - half, 0), size.width - half * 2)) + half
                var line = Path()
                line.move(to: CGPoint(x: x, y: 0))
                line.addLine(to: CGPoint(x: x, y: size.height))
                context.stroke(line, with: .color(RCColor.text), style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [3, 3]))
            }
        }
    }

    /// On a whole pixel, or a straight line is soft at both sides.
    private func snap(_ value: CGFloat) -> CGFloat { (value * scale).rounded() / scale }

    private func jump(to x: CGFloat, in width: CGFloat) { jump(to: Self.ply(at: x, total: total, width: width)) }

    private func jump(to ply: Int) {
        guard let onJump, graded > 0 else { return }
        let next = min(max(ply, 0), graded - 1)
        guard next != current else { return }
        haptic(.valueStep)
        onJump(next)
    }
}
