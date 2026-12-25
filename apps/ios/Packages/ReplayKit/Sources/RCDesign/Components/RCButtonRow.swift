import SwiftUI

/// Two or three buttons that belong together: equally wide in one row, or below each other when a title has no room for its
/// words on one line (large text sizes, a small phone). Give the buttons `fills: true`.
///
///     RCButtonRow {
///         RCButton("Decline", kind: .secondary, fills: true) { decline() }
///         RCButton("Accept", fills: true) { accept() }
///     }
public struct RCButtonRow: Layout {
    private let spacing: CGFloat
    private let main: Int?

    /// `main`: the button at this place gets all the room that is left, and the others are as wide as their titles: "Play vs Bot"
    /// beside a small "See Details".
    public init(spacing: CGFloat = RCSpacing.s8, main: Int? = nil) {
        self.spacing = spacing
        self.main = main
    }

    /// What a button that hugs its title has more than one that fills its place.
    private static let sideRoom = 2 * (RCSpacing.buttonPaddingSecondary - RCSpacing.s6)

    /// The widths of the buttons in one row, or nil when they go below each other.
    static func widths(_ ideals: [CGFloat], in width: CGFloat, spacing: CGFloat, main: Int? = nil) -> [CGFloat]? {
        guard let widest = ideals.max() else { return [] }
        let count = CGFloat(ideals.count)
        let place = width - spacing * (count - 1)
        if let main, ideals.indices.contains(main) {
            let rest = place - ideals.reduce(0, +)
            guard rest >= -0.5 else { return nil }
            let side = min(sideRoom, max(0, rest) / count)
            var widths = ideals.map { $0 + side }
            widths[main] = ideals[main] + rest - side * (count - 1)
            return widths
        }
        // Half a point of tolerance: a width that was measured must fit when it is proposed again.
        if widest <= place / count + 0.5 { return ideals.map { _ in place / count } }
        let rest = place - ideals.reduce(0, +)
        return rest < -0.5 ? nil : ideals.map { $0 + rest / count }
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideals = subviews.map { $0.sizeThatFits(.unspecified).width }
        let count = CGFloat(subviews.count)
        // A row that may choose its width (beside words) gives the titles some air; a filling button keeps little of its own.
        let ideal = ((ideals.max() ?? 0) + RCSpacing.s8) * count + spacing * max(0, count - 1)
        var width = proposal.width ?? ideal
        if width == .infinity { width = ideal }
        guard let widths = Self.widths(ideals, in: width, spacing: spacing, main: main) else {
            let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
            return CGSize(width: width, height: heights.reduce(0, +) + spacing * max(0, count - 1))
        }
        return CGSize(width: width, height: zip(subviews, widths).map { $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height }.max() ?? 0)
    }

    public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let widths = Self.widths(subviews.map { $0.sizeThatFits(.unspecified).width }, in: bounds.width, spacing: spacing, main: main)
        var place = bounds.origin
        for (i, view) in subviews.enumerated() {
            let size = ProposedViewSize(width: widths?[i] ?? bounds.width, height: nil)
            view.place(at: place, anchor: .topLeading, proposal: size)
            if let widths { place.x += widths[i] + spacing } else { place.y += view.sizeThatFits(size).height + spacing }
        }
    }
}

/// Words, and at their end what one can do about them. When little room is left for the words the buttons go below them; at
/// accessibility sizes as soon as the words do not fit beside them on one line.
///
///     RCActionLine { Text(message) } actions: { RCButton("Retry", kind: .text) { retry() } }
public struct RCActionLine<Words: View, Actions: View>: View {
    private let alignment: VerticalAlignment
    private let spacing: CGFloat
    private let rowSpacing: CGFloat
    private let words: Words
    private let actions: Actions
    @Environment(\.dynamicTypeSize) private var textSize

    /// `spacing`: between the words and the actions beside them; `rowSpacing`: when they are below.
    public init(
        alignment: VerticalAlignment = .center, spacing: CGFloat = RCSpacing.sheetGap, rowSpacing: CGFloat = RCSpacing.s8,
        @ViewBuilder words: () -> Words, @ViewBuilder actions: () -> Actions
    ) {
        self.alignment = alignment
        self.spacing = spacing
        self.rowSpacing = rowSpacing
        self.words = words()
        self.actions = actions()
    }

    public var body: some View {
        ActionLineLayout(alignment: alignment, spacing: spacing, rowSpacing: rowSpacing, share: textSize.isAccessibilitySize ? 1 : 0.45) {
            VStack(alignment: .leading, spacing: 0) { words }
            HStack(spacing: spacing) { actions }
        }
    }
}

struct ActionLineLayout: Layout {
    let alignment: VerticalAlignment
    let spacing: CGFloat
    let rowSpacing: CGFloat
    /// The least part of the width that words of more than one line get beside the actions.
    let share: CGFloat

    /// The width for the words beside the actions, or nil when the actions go below.
    static func wordsWidth(_ words: CGFloat, actions: CGFloat, in width: CGFloat, spacing: CGFloat, share: CGFloat) -> CGFloat? {
        guard actions > 0 else { return width }
        let rest = width - actions - spacing
        return words <= rest + 0.5 || rest >= share * width ? rest : nil
    }

    private struct Plan {
        var width: CGFloat
        var height: CGFloat
        var wordsSize: ProposedViewSize
        var actionsSize: ProposedViewSize
        var actionsAt = CGPoint.zero
        var wordsY: CGFloat = 0
    }

    private func plan(_ proposed: CGFloat?, _ subviews: Subviews) -> Plan {
        let (words, actions) = (subviews[0], subviews[1])
        let ideal = (words: words.sizeThatFits(.unspecified).width, actions: actions.sizeThatFits(.unspecified).width)
        var width = proposed ?? .infinity
        if width == .infinity { width = ideal.words + (ideal.actions > 0 ? spacing + ideal.actions : 0) }
        guard let rest = Self.wordsWidth(ideal.words, actions: ideal.actions, in: width, spacing: spacing, share: share) else {
            let size = ProposedViewSize(width: width, height: nil)
            let y = words.sizeThatFits(size).height + rowSpacing
            return Plan(
                width: width, height: y + actions.sizeThatFits(size).height, wordsSize: size, actionsSize: size, actionsAt: CGPoint(x: 0, y: y))
        }
        var plan = Plan(
            width: width, height: 0, wordsSize: ProposedViewSize(width: rest, height: nil),
            actionsSize: ProposedViewSize(width: ideal.actions, height: nil))
        let (a, b) = (words.dimensions(in: plan.wordsSize), actions.dimensions(in: plan.actionsSize))
        guard ideal.actions > 0 else {
            plan.height = a.height
            return plan
        }
        let line = max(a[alignment], b[alignment])
        plan.wordsY = line - a[alignment]
        plan.actionsAt = CGPoint(x: width - ideal.actions, y: line - b[alignment])
        plan.height = max(plan.wordsY + a.height, plan.actionsAt.y + b.height)
        return plan
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let plan = plan(proposal.width, subviews)
        return CGSize(width: plan.width, height: plan.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let plan = plan(bounds.width, subviews)
        subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.minY + plan.wordsY), anchor: .topLeading, proposal: plan.wordsSize)
        subviews[1].place(at: CGPoint(x: bounds.minX + plan.actionsAt.x, y: bounds.minY + plan.actionsAt.y), anchor: .topLeading, proposal: plan.actionsSize)
    }

    /// An icon in front stands on the first line of the words.
    func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGFloat? {
        guard guide == .firstTextBaseline else { return nil }
        let plan = plan(bounds.width, subviews)
        return bounds.minY + plan.wordsY + subviews[0].dimensions(in: plan.wordsSize)[guide]
    }
}
