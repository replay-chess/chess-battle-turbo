import RCDesign
import SwiftUI

public enum RCResultOutcome: Sendable {
    case victory, defeat, draw, cancelled, watched
    /// An aborted game: nobody won, and it is no draw.
    case neutral

    var title: String {
        switch self {
        case .victory: "Victory"
        case .defeat: "Defeat"
        case .draw: "Draw"
        case .cancelled: "Cancelled"
        case .watched: "Spectating · result"
        case .neutral: "Result"
        }
    }

    /// Beside the words, for a game that ended for this person.
    var art: RCArt? {
        switch self {
        case .victory: .resultWin
        case .defeat: .resultLoss
        case .draw: .resultDraw
        case .cancelled, .watched, .neutral: nil
        }
    }

    var color: Color {
        switch self {
        case .victory: RCColor.good
        case .defeat: RCColor.bad
        case .draw, .cancelled, .watched, .neutral: RCColor.textSoft
        }
    }
}

/// Names the scrolling part of the card.
private let resultSpace = "result"

/// The end of a game (`05` §9.9). It takes the place of the strip under the final board and never covers the board.
public struct RCResultCard<Slots: View>: View {
    private let outcome: RCResultOutcome
    private let title: String
    private let method: String?
    private let rating: String?
    private let primary: RCReviewBar.Primary?
    private let actions: [RCControl]
    private let slots: Slots

    /// Where the content ends, in the part that is in view.
    @State private var end: CGFloat = 0
    @State private var headHeight: CGFloat = 0
    @Namespace private var last
    @Environment(\.dynamicTypeSize) private var textSize

    /// `title` "You won by checkmate", `method` "Checkmate · move 17", `rating` "Blitz 1184 → 1192 (+8)". `slots` in the order
    /// rating, tournament, accuracy, bank, coach, legend. `actions`: at most three: Rematch, New Game, Share.
    public init(
        _ outcome: RCResultOutcome, title: String, method: String? = nil, rating: String? = nil, primary: RCReviewBar.Primary? = nil,
        actions: [RCControl] = [], @ViewBuilder slots: () -> Slots = { EmptyView() }
    ) {
        self.outcome = outcome
        self.title = title
        self.method = method
        self.rating = rating
        self.primary = primary
        self.actions = actions
        self.slots = slots()
    }

    public var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { scroll in
                GeometryReader { frame in
                    ScrollView {
                        VStack(alignment: .leading, spacing: RCSpacing.s12) {
                            head.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headHeight = $0 }
                            slots
                            Color.clear.frame(height: 0).id(last)
                        }
                        .padding(RCSpacing.s16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(resultSpace)).maxY } action: { end = $0 }
                    }
                    .coordinateSpace(.named(resultSpace))
                    .scrollBounceBehavior(.basedOnSize)
                    .overlay(alignment: .bottomTrailing) {
                        if end - frame.size.height > RCSpacing.s16 + 1 {
                            RCButton("More Below", trailingIcon: .disclosure, kind: .control, size: .small) {
                                withAnimation { scroll.scrollTo(last, anchor: .bottom) }
                            }
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .padding(.trailing, RCSpacing.s16)
                            .padding(.bottom, RCSpacing.s4)
                        }
                    }
                }
            }
            // The result itself is always in view; on a short screen the board above gives way a little.
            .frame(minHeight: min(headHeight + RCSpacing.s16 * 2, Self.headLimit))
            if primary != nil || !actions.isEmpty { bar }
        }
        .accessibilityElement(children: .contain)
    }

    private static var headLimit: CGFloat { 160 }

    private var head: some View {
        HStack(alignment: .top, spacing: RCSpacing.s12) {
            words.frame(maxWidth: .infinity, alignment: .leading)
            // Large words need the whole line.
            if let art = outcome.art, art.isAvailable, !textSize.isAccessibilitySize {
                art.image.resizable().scaledToFit().frame(width: Self.artSize, height: Self.artSize).accessibilityHidden(true)
            }
        }
    }

    private static var artSize: CGFloat { 72 }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            Text(verbatim: outcome.title).rcTextStyle(RCType.overline).foregroundStyle(outcome.color)
            Text(verbatim: title).rcTextStyle(RCType.result).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            if let method { Text(verbatim: method).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
            if let rating { Text(verbatim: rating).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text) }
        }
        // The board keeps its place above; what comes in the slots grows without a limit and scrolls.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private var bar: some View {
        VStack(spacing: RCSpacing.s8) {
            if let primary {
                RCButton(primary.title, icon: primary.icon, size: .large, fills: true, isLoading: primary.isLoading, action: primary.action)
                    .disabled(primary.isDisabled)
            }
            if !actions.isEmpty {
                // Three in a row: larger words take the place of the icons.
                HStack(spacing: RCSpacing.s8) {
                    ForEach(actions) { action in
                        RCButton(action.title, icon: textSize > .large ? nil : action.icon, kind: .control, fills: true, isLoading: action.isLoading, action: action.action)
                            .disabled(action.isDisabled)
                    }
                }
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, RCSpacing.s16)
        .padding(.vertical, RCSpacing.s8)
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule() }
    }
}
