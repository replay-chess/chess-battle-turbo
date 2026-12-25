import SwiftUI

/// A choice in a box, 44 high (`05` §10).
public struct RCChip: View {
    private let title: String
    private let icon: RCIcon?
    private let isOn: Bool
    private let isMono: Bool
    private let isRemovable: Bool
    private let fills: Bool
    private let action: @MainActor () -> Void

    /// `isMono`: numbers in a grid, "5+3". `isRemovable`: an active filter with an X; a tap takes it away.
    public init(
        _ title: String, icon: RCIcon? = nil, isOn: Bool, isMono: Bool = false, isRemovable: Bool = false, fills: Bool = false,
        action: @escaping @MainActor () -> Void
    ) {
        self.title = title
        self.icon = icon
        self.isOn = isOn
        self.isMono = isMono
        self.isRemovable = isRemovable
        self.fills = fills
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s6) {
                if let icon { icon.scaled(size: RCSize.iconControl) }
                Text(verbatim: title).rcTextStyle(isMono ? RCType.moveReview : RCType.buttonSecondary)
                    .lineLimit(isMono ? 1 : nil).fixedSize(horizontal: false, vertical: true)
                if isRemovable { RCIcon.close.scaled(size: Self.removeIcon) }
            }
            .padding(.horizontal, isMono ? RCSpacing.s4 : RCSpacing.buttonPaddingSecondary)
            .padding(.vertical, RCSpacing.s4)
            .frame(maxWidth: fills || isMono ? .infinity : nil, minHeight: RCSize.chip)
        }
        .buttonStyle(RCControlStyle(colors: isOn ? .on : .outline))
        .accessibilityLabel(isRemovable ? "Remove filter: \(title)" : title)
        .accessibilityAddTraits(isOn && !isRemovable ? .isSelected : [])
    }

    private static let removeIcon: CGFloat = 14
}

/// Chips that wrap into rows, of which exactly one is on: a tap on that one changes nothing.
public struct RCChipGroup<Option: Hashable>: View {
    private let options: [Option]
    @Binding private var selection: Option
    private let columns: Int?
    private let title: (Option) -> String
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.dynamicTypeSize) private var textSize

    /// `columns`: an even grid of mono chips, as for time controls, with half as many columns at accessibility text sizes;
    /// nil lets the chips flow.
    public init(_ options: [Option], selection: Binding<Option>, columns: Int? = nil, title: @escaping (Option) -> String) {
        self.options = options
        _selection = selection
        self.columns = columns
        self.title = title
    }

    public var body: some View {
        Group {
            if let columns {
                let count = textSize.isAccessibilitySize ? (columns + 1) / 2 : columns
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s6), count: count), spacing: RCSpacing.s6) {
                    chips(isMono: true)
                }
            } else {
                RCFlow(spacing: RCSpacing.s8) { chips(isMono: false) }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func chips(isMono: Bool) -> some View {
        ForEach(options, id: \.self) { option in
            RCChip(title(option), isOn: option == selection, isMono: isMono) {
                guard option != selection else { return }
                selection = option
                haptic(.valueStep)
            }
        }
    }
}

/// Items one after the other, in as many rows as they need.
public struct RCFlow: Layout {
    private let spacing: CGFloat
    private let rowSpacing: CGFloat

    public init(spacing: CGFloat = RCSpacing.s8, rowSpacing: CGFloat? = nil) {
        self.spacing = spacing
        self.rowSpacing = rowSpacing ?? spacing
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(in: proposal.width ?? .infinity, subviews)
        return CGSize(
            width: rows.map(\.width).max() ?? 0,
            height: rows.map(\.height).reduce(0, +) + rowSpacing * CGFloat(max(0, rows.count - 1)))
    }

    public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(in: bounds.width, subviews) {
            var x = bounds.minX
            for item in row.items {
                subviews[item.index].place(
                    at: CGPoint(x: x, y: y + (row.height - item.size.height) / 2), proposal: ProposedViewSize(item.size))
                x += item.size.width + spacing
            }
            y += row.height + rowSpacing
        }
    }

    private struct Row {
        var items: [(index: Int, size: CGSize)] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func rows(in width: CGFloat, _ subviews: Subviews) -> [Row] {
        var rows: [Row] = []
        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(.unspecified)
            // Wider than the whole row: it gets the row, and the height for a second line.
            if size.width > width { size = CGSize(width: width, height: subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil)).height) }
            // Half a point of tolerance: a width that was measured must fit when it is proposed again.
            if var row = rows.last, row.width + spacing + size.width <= width + 0.5 {
                row.items.append((index, size))
                row.width += spacing + size.width
                row.height = max(row.height, size.height)
                rows[rows.count - 1] = row
            } else {
                rows.append(Row(items: [(index, size)], width: size.width, height: size.height))
            }
        }
        return rows
    }
}
