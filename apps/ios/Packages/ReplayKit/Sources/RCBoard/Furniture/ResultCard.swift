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
    @State private var contentHeight: CGFloat = 0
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
        // Read here: a state that only a closure of `GeometryReader` reads does not draw the view again.
        let end = end
        VStack(spacing: 0) {
            ScrollViewReader { scroll in
                GeometryReader { frame in
                    // What does not fit scrolls above a strip for the hint, which so never covers a word. At the end of the
                    // content the strip stays, empty: nothing jumps.
                    let hasStrip = contentHeight > frame.size.height + 1
                    let height = frame.size.height - (hasStrip ? Self.strip : 0)
                    VStack(spacing: 0) {
                        content.frame(height: max(0, height))
                        if hasStrip {
                            hint(isShown: end - height > RCSpacing.s16 + 1) { withAnimation { scroll.scrollTo(last, anchor: .bottom) } }
                        }
                    }
                }
            }
            // The result itself is always in view; on a short screen the board above gives way a little.
            .frame(minHeight: min(contentHeight, min(RCSpacing.s16 + headHeight + RCSpacing.s4, Self.headLimit) + Self.strip))
            if primary != nil || !actions.isEmpty { bar }
        }
        .accessibilityElement(children: .contain)
    }

    private static var headLimit: CGFloat { 190 }
    private static var strip: CGFloat { RCSize.touchTarget }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    head.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headHeight = $0 }
                    slots
                }
                .padding(RCSpacing.s16)
                Color.clear.frame(height: 0).id(last)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(resultSpace)).maxY } action: { end = $0 }
        }
        .coordinateSpace(.named(resultSpace))
        .scrollBounceBehavior(.basedOnSize)
    }

    private func hint(isShown: Bool, scroll: @escaping @MainActor () -> Void) -> some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            if isShown {
                RCButton("More Below", trailingIcon: .disclosure, kind: .control, size: .small, action: scroll)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
        }
        .padding(.trailing, RCSpacing.s16)
        .frame(height: Self.strip)
    }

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
        // What comes in the slots grows without a limit and scrolls.
        .underBoard()
    }

    private var bar: some View {
        VStack(spacing: RCSpacing.s8) {
            if let primary {
                RCButton(primary.title, icon: primary.icon, size: .large, fills: true, isLoading: primary.isLoading, action: primary.action)
                    .disabled(primary.isDisabled)
            }
            if !actions.isEmpty {
                // Three in a row: larger words take the place of the icons.
                RCButtonRow {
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
