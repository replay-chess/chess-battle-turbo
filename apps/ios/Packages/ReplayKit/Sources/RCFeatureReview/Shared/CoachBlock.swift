import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The coach's paragraph beside the "C".
struct CoachBlock: View {
    private let text: String
    private let isVerified: Bool
    /// A better text is on its way.
    private let isWriting: Bool
    private let pawnMoves: Set<String>

    init(_ text: String, isVerified: Bool = false, isWriting: Bool = false, pawnMoves: Set<String> = []) {
        self.text = text
        self.isVerified = isVerified
        self.isWriting = isWriting
        self.pawnMoves = pawnMoves
    }

    init(_ sentences: [ReviewSentence], isVerified: Bool = false, isWriting: Bool = false, pawnMoves: Set<String> = []) {
        self.init(sentences.map(\.t).joined(separator: " "), isVerified: isVerified, isWriting: isWriting, pawnMoves: pawnMoves)
    }

    var body: some View {
        HStack(alignment: .top, spacing: RCSpacing.sheetGap) {
            RCCoachMark()
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                RCMoveProse(text, pawnMoves: pawnMoves)
                    .foregroundStyle(RCColor.text)
                    .id(isVerified)
                    .transition(.opacity)
                    // The first line stands in the middle of the 28 pt mark.
                    .padding(.top, RCSpacing.s2)
                if isVerified {
                    RCVerified()
                } else if isWriting {
                    Text(ReviewCopy.writingText).rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .rcAnimation(RCMotion.fade, value: isVerified)
        .accessibilityElement(children: .combine)
    }
}

/// "VERIFIED": every move in the text was checked with the engine.
struct RCVerified: View {
    var body: some View {
        HStack(spacing: RCSpacing.s4) {
            RCIcon.selected.view(size: RCSize.iconTag, weight: .bold)
            Text("Verified").rcTextStyle(RCType.tag)
        }
        .foregroundStyle(RCColor.good)
        .accessibilityElement(children: .combine)
    }
}

/// A box with a sentence: good, bad or plain, as the review's colours have it.
struct ReviewNote<Content: View>: View {
    enum Tone { case plain, good, bad }
    let tone: Tone
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, RCSpacing.sheetGap)
            .background(fill, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(border, lineWidth: RCStroke.hairline) }
    }

    private var fill: Color {
        switch tone {
        case .plain: RCColor.fill
        case .good: RCColor.reviewGoodFill
        case .bad: RCColor.reviewBadFill
        }
    }

    private var border: Color {
        switch tone {
        case .plain: RCColor.border
        case .good: RCColor.reviewGoodBorder
        case .bad: RCColor.reviewBadBorder
        }
    }
}
