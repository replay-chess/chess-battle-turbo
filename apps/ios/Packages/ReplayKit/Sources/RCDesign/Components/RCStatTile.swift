import SwiftUI

/// A number with its name (`05` §12 "Session summary", profile tiles).
public struct RCStatTile: View {
    public enum Size: Sendable {
        /// Mono 32: the summary of a session.
        case large
        /// Mono 20: three or four in a row.
        case small
    }

    private let label: String
    private let value: String
    private let detail: String?
    private let tone: RCTone
    private let size: Size
    @Environment(\.dynamicTypeSize) private var textSize

    /// `detail`: "+38", "of 12", in `tone`.
    public init(_ label: String, value: String, detail: String? = nil, tone: RCTone = .neutral, size: Size = .small) {
        self.label = label
        self.value = value
        self.detail = detail
        self.tone = tone
        self.size = size
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            // Not `minimumScaleFactor`: with a set line height it shrinks words that fit, and cuts others.
            ViewThatFits(in: .horizontal) {
                name(1).lineLimit(1)
                name(0.8).lineLimit(1)
                name(0.8)
            }
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) { number(isLarge ? RCType.statNumber : RCType.clock) }
                VStack(alignment: .leading, spacing: RCSpacing.s2) { number(isLarge ? RCType.statNumber : RCType.clock) }
                VStack(alignment: .leading, spacing: RCSpacing.s2) { number(isLarge ? RCType.clock : RCType.move) }
            }
        }
        .padding(RCSpacing.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
    }

    /// The style of the small number stops growing, as the clocks do: beside a very large name it would look lost.
    private var isLarge: Bool { size == .large || textSize.isAccessibilitySize }

    private func name(_ scale: CGFloat) -> some View {
        Text(verbatim: label).rcTextStyle(RCType.overline.withSize(RCType.overline.size * scale)).foregroundStyle(RCColor.textSoft)
    }

    @ViewBuilder private func number(_ style: RCTextStyle) -> some View {
        Text(verbatim: value).rcTextStyle(style).foregroundStyle(RCColor.text).lineLimit(1).fixedSize()
        if let detail { Text(verbatim: detail).rcTextStyle(RCType.rating).foregroundStyle(tone.text).lineLimit(1).fixedSize() }
    }
}

/// Tiles side by side in one frame with lines between them, as many in a row as `columns`.
public struct RCStatGrid: View {
    public struct Item: Identifiable, Sendable {
        public let label: String
        public let value: String
        public let detail: String?
        public let tone: RCTone
        public var id: String { label }
        public init(_ label: String, value: String, detail: String? = nil, tone: RCTone = .neutral) {
            self.label = label
            self.value = value
            self.detail = detail
            self.tone = tone
        }
    }

    private let items: [Item]
    private let asked: Int
    @Environment(\.dynamicTypeSize) private var textSize

    public init(_ items: [Item], columns: Int = 3) {
        self.items = items
        asked = columns
    }

    /// Large names and numbers need wider tiles.
    static func columns(_ asked: Int, at size: DynamicTypeSize) -> Int {
        size >= .accessibility3 ? 1 : size.isAccessibilitySize ? min(2, asked) : asked
    }

    public var body: some View {
        // Each tile's own border; neighbours share one line. Not a lazy grid: that one measures the numbers too narrow at
        // first and leaves them cut.
        let line = -RCStroke.hairline
        let columns = Self.columns(asked, at: textSize)
        VStack(spacing: line) {
            ForEach(Array(stride(from: 0, to: items.count, by: columns)), id: \.self) { start in
                HStack(spacing: line) {
                    ForEach(start..<start + columns, id: \.self) { i in
                        if items.indices.contains(i) {
                            RCStatTile(items[i].label, value: items[i].value, detail: items[i].detail, tone: items[i].tone)
                        } else {
                            Color.clear.frame(maxWidth: .infinity).frame(height: 0)
                        }
                    }
                }
            }
        }
    }
}
