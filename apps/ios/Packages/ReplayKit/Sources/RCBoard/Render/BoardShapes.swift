import CoreGraphics
import RCChess
import RCDesign

/// The outline of an arrow in the 800 by 800 space of `05` §8.6. A knight's arrow bends, long leg first.
struct ArrowShape {
    let start, base, tip: CGPoint
    let corner: CGPoint?
    private let across: CGVector

    init(_ arrow: BoardArrow, orientation: Side) {
        let from = arrow.from.centre(orientation, in: RCBoardTokens.arrowSpace)
        let to = arrow.to.centre(orientation, in: RCBoardTokens.arrowSpace)
        let files = abs(arrow.from.file - arrow.to.file)
        let ranks = abs(arrow.from.rank - arrow.to.rank)
        if (files, ranks) == (1, 2) || (files, ranks) == (2, 1) {
            corner = abs(to.x - from.x) > abs(to.y - from.y) ? CGPoint(x: to.x, y: from.y) : CGPoint(x: from.x, y: to.y)
        } else {
            corner = nil
        }
        let first = Self.unit(from, corner ?? to)
        let last = Self.unit(corner ?? from, to)
        start = Self.along(from, first, RCBoardTokens.arrowStartInset)
        tip = Self.along(to, last, -RCBoardTokens.arrowTipInset)
        base = Self.along(tip, last, -RCBoardTokens.arrowHeadLength)
        across = CGVector(dx: -last.dy * RCBoardTokens.arrowHeadHalfWidth, dy: last.dx * RCBoardTokens.arrowHeadHalfWidth)
    }

    var head: CGPath {
        let path = CGMutablePath()
        path.move(to: tip)
        path.addLine(to: CGPoint(x: base.x + across.dx, y: base.y + across.dy))
        path.addLine(to: CGPoint(x: base.x - across.dx, y: base.y - across.dy))
        path.closeSubpath()
        return path
    }

    /// Round at the start and at the bend. The part under the head is cut away: both are translucent, and an overlap
    /// would show as a darker cap.
    var shaft: CGPath {
        let line = CGMutablePath()
        line.move(to: start)
        if let corner { line.addLine(to: corner) }
        line.addLine(to: base)
        return line.copy(strokingWithWidth: RCBoardTokens.arrowShaft, lineCap: .round, lineJoin: .round, miterLimit: 1)
            .normalized(using: .winding).subtracting(head)
    }

    private static func unit(_ a: CGPoint, _ b: CGPoint) -> CGVector {
        let length = max(hypot(b.x - a.x, b.y - a.y), 1)
        return CGVector(dx: (b.x - a.x) / length, dy: (b.y - a.y) / length)
    }

    private static func along(_ point: CGPoint, _ direction: CGVector, _ distance: CGFloat) -> CGPoint {
        CGPoint(x: point.x + direction.dx * distance, y: point.y + direction.dy * distance)
    }
}

extension BoardArrow.Paint {
    func colors(dark: Bool, highContrast: Bool) -> (shaft: RCColorValue, head: RCColorValue) {
        switch self {
        case .standard:
            (
                RCBoardTokens.arrow.resolve(dark: dark, highContrast: highContrast),
                RCBoardTokens.arrowHead.resolve(dark: dark, highContrast: highContrast)
            )
        case .line(let line):
            (line.value.opacity(RCBoardTokens.arrowShaftOpacity), line.value.opacity(RCBoardTokens.arrowHeadOpacity))
        // As the web draws an arrow in any other colour.
        case .color(let color): (color.opacity(0.85), color.opacity(0.9))
        }
    }
}

/// Where a badge is drawn and which picture it is.
enum BadgePlace {
    /// Top-left corner of the badge's box: over the square's top-right corner, never outside the board.
    static func origin(of square: Square, orientation: Side, board: CGFloat) -> CGPoint {
        let side = board / 8
        let box = side * RCBoardTokens.badge
        let over = side * RCBoardTokens.badgeOffset
        let (column, row) = square.displayPosition(orientation)
        return CGPoint(
            x: min(CGFloat(column + 1) * side - box + over, board - box), y: max(CGFloat(row) * side - over, 0))
    }

    /// Nil for the one grade that is drawn (`RCGradeBadge`).
    static func assetName(_ badge: BoardBadge, on square: Square, in placement: BoardPlacement) -> String? {
        switch badge {
        case .grade(let grade): grade.assetName
        case .end(let end): end.assetName(onWhiteKing: placement[square]?.side != .black)
        }
    }
}
