import RCChess
import RCDesign
import SwiftUI

/// The coach's mark: a "C" on the accent, 28 beside a paragraph.
public struct RCCoachMark: View {
    private let size: CGFloat
    public init(size: CGFloat = RCSize.avatarXS) { self.size = size }

    public var body: some View {
        Text(verbatim: "C")
            .font(RCType.tagMedium.fixedFont(size: size * 0.4))
            .foregroundStyle(RCColor.onAccent)
            .frame(width: size, height: size)
            .background(RCColor.accent, in: .circle)
            .accessibilityHidden(true)
    }
}

/// Words with their chess moves in the mono face: "The game was decided by 21.Bxc6."
public struct RCMoveProse: View {
    private let text: String
    private let style: RCTextStyle
    private let pawnMoves: Set<String>

    /// `pawnMoves`: SANs like "b3" that are moves in this text, not squares.
    public init(_ text: String, style: RCTextStyle = RCType.body, pawnMoves: Set<String> = []) {
        self.text = text
        self.style = style
        self.pawnMoves = pawnMoves
    }

    public var body: some View { Text(Self.attributed(text, style: style, pawnMoves: pawnMoves)).rcTextStyle(style) }

    /// The same text for joining with others: `Text(…) + Text(RCMoveProse.attributed(…))`.
    public static func attributed(_ text: String, style: RCTextStyle = RCType.body, pawnMoves: Set<String> = []) -> AttributedString {
        // A little smaller: the mono face looks larger than the text around it.
        let mono = RCType.move.withSize(style.size * 0.94).font
        return MoveText.parts(text, pawnMoves: pawnMoves).reduce(into: AttributedString()) { whole, part in
            var run = AttributedString(part.text)
            if part.san != nil { run.font = mono }
            whole += run
        }
    }
}

/// A label in capitals whose chess moves keep their letters: "AFTER 18…Bg3 · VS TAL_FAN_77". "BG3" would be no move.
public struct RCMoveOverline: View {
    private let text: String
    public init(_ text: String) { self.text = text }

    public var body: some View {
        Text(verbatim: MoveText.parts(text).map { $0.san == nil ? $0.text.uppercased() : $0.text }.joined())
            .textCase(nil)
            .rcTextStyle(RCType.overline)
            .accessibilityLabel(text)
    }
}
