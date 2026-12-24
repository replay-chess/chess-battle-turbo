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

    public var body: some View { Text(attributed).rcTextStyle(style) }

    private var attributed: AttributedString {
        // A little smaller: the mono face looks larger than the text around it.
        let mono = RCType.move.withSize(style.size * 0.94).font
        return MoveText.parts(text, pawnMoves: pawnMoves).reduce(into: AttributedString()) { whole, part in
            var run = AttributedString(part.text)
            if part.san != nil { run.font = mono }
            whole += run
        }
    }
}
