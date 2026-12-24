import RCChess
import RCDesign
import SwiftUI

/// Who stands better (`05` §9.6): 96 by 8 in the opponent's bar on a phone, or 14 wide beside the board on a tablet.
public struct RCEvalBar: View {
    public enum Style: Sendable { case phone, tablet }

    private let whiteShare: Double
    private let orientation: Side
    private let score: String?
    private let style: Style

    /// `whiteShare`: White's winning chance, 0 to 100. `orientation`: whose side is at the bottom. `score`: "+0.8", "−1.3",
    /// "M3" from the viewer's side; beside the bar on a phone, read out on both.
    public init(whiteShare: Double, orientation: Side, score: String? = nil, style: Style = .phone) {
        self.whiteShare = min(max(whiteShare, 0), 100)
        self.orientation = orientation
        self.score = score
        self.style = style
    }

    public var body: some View {
        Group {
            switch style {
            case .phone: phone
            case .tablet: tablet
            }
        }
        .rcAnimation(RCMotion.evalBar, value: whiteShare)
        .accessibilityElement()
        .accessibilityLabel("Evaluation")
        .accessibilityValue(score ?? "White \(Int(whiteShare.rounded())) percent")
    }

    private var phone: some View {
        HStack(spacing: RCSpacing.s8) {
            if let score {
                Text(verbatim: score).rcTextStyle(RCType.rating, capped: true).foregroundStyle(RCColor.textSoft).lineLimit(1).fixedSize()
            }
            // White's share from the left for White, from the right for Black.
            ZStack(alignment: orientation == .white ? .leading : .trailing) {
                RCBoardTokens.evalTrack.color
                RCBoardTokens.evalWhitePhone.color.frame(width: RCBoardTokens.evalBarWidth * whiteShare / 100)
            }
            .frame(width: RCBoardTokens.evalBarWidth, height: RCBoardTokens.evalBarHeight)
        }
    }

    private var tablet: some View {
        GeometryReader { proxy in
            ZStack(alignment: orientation == .white ? .bottom : .top) {
                RCBoardTokens.evalTrack.color
                RCBoardTokens.evalWhiteTablet.color.frame(height: proxy.size.height * whiteShare / 100)
            }
            .overlay { RCBoardTokens.evalMidline.color.frame(height: RCStroke.hairline) }
            .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        }
        .frame(width: RCBoardTokens.evalBarTablet)
    }
}
