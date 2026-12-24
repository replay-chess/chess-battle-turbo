import SwiftUI

/// The badge of a move grade (`05` §8.7): the owner's picture, or a disc with its glyph for the one grade without a
/// picture. Sizes: `RCBoardTokens.badgeStrip`, `badgeList`, `badgeTable`.
public struct RCGradeBadge: View {
    private let grade: RCMoveGrade
    private let size: CGFloat

    public init(_ grade: RCMoveGrade, size: CGFloat = RCBoardTokens.badgeList) {
        self.grade = grade
        self.size = size
    }

    public var body: some View {
        Group {
            if let image = grade.image {
                image.resizable().interpolation(.high).scaledToFit()
            } else {
                disc
            }
        }
        .frame(width: size, height: size)
        .accessibilityElement()
        .accessibilityLabel(grade.label)
        .accessibilityAddTraits(.isImage)
    }

    /// The ink of "!?" is this much right of the middle of its box, in em: the "!" is narrow.
    private static let inkOffset: CGFloat = 0.085

    private var disc: some View {
        Circle().fill(grade.color.color)
            .overlay {
                if let glyph = grade.glyph {
                    let em = size * RCBoardTokens.badgeGlyphSize
                    // Letter by letter: Geist Mono has a ligature for "!?" that is drawn beside its own box.
                    HStack(spacing: em * RCBoardTokens.badgeGlyphTracking) {
                        ForEach(Array(glyph.enumerated()), id: \.offset) { _, letter in
                            Text(verbatim: String(letter)).font(.custom(RCBoardTokens.badgeFontName, fixedSize: em)).fixedSize()
                        }
                    }
                    .foregroundStyle(RCBoardTokens.badgeGlyph.color)
                    .offset(x: -em * Self.inkOffset)
                }
            }
    }
}
