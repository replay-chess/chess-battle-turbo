import RCBoard
import RCDesign
import SwiftUI

/// How a screen with a board shares its room: on a phone the board takes the width and the panel the rest, on a wide
/// window they stand side by side.
struct StageMetrics: Equatable {
    var size: CGSize
    /// Everything of fixed height above and below the board, without the panel.
    var bars: CGFloat
    /// The person pulled the panel up: the board gives way.
    var isExpanded = false

    static let panelMin: CGFloat = 136
    static let panelMaxWidth: CGFloat = 420
    /// On a tablet held upright the words keep to the width of the board, with its margin on both sides.
    static let columnWidth = RCSize.maxBoardReview + RCSpacing.screenMargin * 2

    var isWide: Bool { size.width >= 700 && size.width > size.height }
    /// Little height: smaller bars, no long notes.
    var isCompact: Bool { size.height <= RCSize.compactStageHeight }

    var board: CGFloat {
        if isWide {
            return max(RCSize.minBoard, min(size.height - bars, size.width - Self.panelMaxWidth, RCSize.maxBoardReview))
        }
        if isExpanded { return min(RCSize.minBoard, size.width) }
        return min(size.width, RCSize.maxBoardReview, max(RCSize.minBoard, size.height - bars - Self.panelMin))
    }

    /// The grabber does something only when the board can get much smaller.
    var canExpand: Bool {
        var normal = self
        normal.isExpanded = false
        return !isWide && normal.board > RCSize.minBoard + 40
    }
}

/// The panel under or beside a board: a grabber that gives the text more room, then what scrolls.
struct StagePanel<Content: View>: View {
    @Binding var isExpanded: Bool
    let canExpand: Bool
    /// When this changes, the panel goes back to its top: there is an answer to read.
    var top: String?
    @ViewBuilder let content: Content
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 0) {
            if canExpand { grabber }
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: RCSpacing.sheetGap) { content }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, RCSpacing.sheetPadding)
                        .padding(.top, canExpand ? 0 : RCSpacing.s12)
                        .padding(.bottom, RCSpacing.s12)
                        .stageColumn()
                        .id("content")
                }
                .scrollBounceBehavior(.basedOnSize)
                .onChange(of: top) { if top != nil { reader.scrollTo("content", anchor: .top) } }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background { RCColor.surface }
        .overlay(alignment: .top) { RCRule() }
        // Large words need the room more than the board does. The grabber gives the board its size back.
        .onAppear { if typeSize.isAccessibilitySize, canExpand { isExpanded = true } }
    }

    private var grabber: some View {
        Capsule().fill(RCColor.borderStrong)
            .frame(width: RCSize.grabberWidth, height: RCSize.grabberHeight)
            .frame(maxWidth: .infinity, minHeight: 22)
            .contentShape(Rectangle().inset(by: -8))
            .gesture(
                DragGesture(minimumDistance: 6).onEnded { drag in
                    if abs(drag.translation.height) > 24 { set(drag.translation.height < 0) }
                }
            )
            .onTapGesture { set(!isExpanded) }
            .accessibilityElement()
            .accessibilityLabel(isExpanded ? "Larger board" : "More room for the text")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { set(!isExpanded) }
    }

    private func set(_ next: Bool) {
        withAnimation(RCMotion.disclosure.animation(reduceMotion: reduceMotion)) { isExpanded = next }
    }
}

extension View {
    /// Keeps what stands under the board to the board's width.
    func stageColumn() -> some View { frame(maxWidth: StageMetrics.columnWidth).frame(maxWidth: .infinity) }

    /// The same for the bar at the bottom, whose ground and line go from edge to edge.
    func stageFooter() -> some View {
        // Large words make the bar higher; the panel above gives the room, not the button.
        fixedSize(horizontal: false, vertical: true)
            .stageColumn()
            .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
            .overlay(alignment: .top) { RCRule() }
    }
}

/// Two or three buttons beside each other; under each other when their words do not fit.
struct ButtonRow<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: RCSpacing.targetGap) { content }
            VStack(alignment: .leading, spacing: RCSpacing.targetGap) { content }
        }
    }
}
