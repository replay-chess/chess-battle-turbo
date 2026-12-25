import RCChess
import RCDesign
import SwiftUI

/// One move in a strip or a list.
public struct RCMoveItem: Identifiable, Hashable, Sendable {
    /// Counted from White's first move of the game: 1 is White's, 2 is Black's answer.
    public let ply: Int
    public let san: String
    public let grade: RCMoveGrade?

    public init(ply: Int, san: String, grade: RCMoveGrade? = nil) {
        self.ply = ply
        self.san = san
        self.grade = grade
    }

    public var id: Int { ply }
    public var side: Side { ply % 2 == 1 ? .white : .black }
    public var number: Int { (ply - 1) / 2 + 1 }
    /// "12.Nf3", "12…Nf6".
    public var text: String { GameText.numbered(san, ply: ply) }
    /// "12. White, Nf3, Blunder".
    var spoken: String { "\(number). \(side.name), \(san)\(grade.map { ", \($0.label)" } ?? "")" }

    /// The moves of a game that starts at `startPly` (0 for a normal game).
    public static func list(_ sans: [String], startPly: Int = 0, grades: [RCMoveGrade?] = []) -> [RCMoveItem] {
        sans.enumerated().map { i, san in
            RCMoveItem(ply: startPly + i + 1, san: san, grade: grades.indices.contains(i) ? grades[i] : nil)
        }
    }
}

/// The moves in one line that scrolls (`05` §9.5): 44 high in a game, with a button for the whole list; 48 high with badges
/// in a review.
public struct RCMoveStrip: View {
    public enum Style: Sendable { case game, review }

    private let moves: [RCMoveItem]
    private let current: Int?
    private let style: Style
    private let onSelect: @MainActor (Int) -> Void
    private let onList: (@MainActor () -> Void)?
    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var width: CGFloat = 0

    /// `current`: the ply on the board. `onSelect` gets a ply. `onList`: the button at the end that opens `RCMoveList` in a
    /// sheet of 60 %.
    public init(
        _ moves: [RCMoveItem], current: Int?, style: Style = .game, onSelect: @escaping @MainActor (Int) -> Void,
        onList: (@MainActor () -> Void)? = nil
    ) {
        self.moves = moves
        self.current = current
        self.style = style
        self.onSelect = onSelect
        self.onList = onList
    }

    public var body: some View {
        HStack(spacing: 0) {
            ScrollViewReader { scroll in
                ScrollView(.horizontal) {
                    Group {
                        // A lazy row only guesses its width, and a jump to the last move of a game can end short of it.
                        if moves.count <= Self.wholeRow {
                            HStack(spacing: RCSpacing.s2) { cells }
                        } else {
                            LazyHStack(spacing: RCSpacing.s2) { cells }
                        }
                    }
                    .padding(.horizontal, RCSpacing.s8)
                    // Few moves stand at the start of the line, not where the scroll view would put them.
                    .frame(minWidth: width, alignment: .leading)
                }
                .scrollIndicators(.hidden)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
                .defaultScrollAnchor(style == .game ? .trailing : .center)
                .onChange(of: current) { show(current, in: scroll, isAnimated: true) }
                .onChange(of: moves.count) { show(current, in: scroll, isAnimated: true) }
                .onAppear { show(current, in: scroll, isAnimated: false) }
            }
            if let onList {
                RCRule(RCColor.border, axis: .vertical)
                RCIconButton(.moveList, label: "Show All Moves", kind: .ghost, action: onList)
            }
        }
        .frame(height: height)
        .overlay(alignment: .top) { RCRule() }
        .overlay(alignment: .bottom) { RCRule() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Moves")
    }

    private static let wholeRow = 200

    private var cells: some View { ForEach(moves) { cell($0).id($0.ply) } }

    private var height: CGFloat { style == .game ? RCSize.touchTarget : RCSize.buttonLarge }

    private func show(_ ply: Int?, in scroll: ScrollViewProxy, isAnimated: Bool) {
        guard let ply else { return }
        // The newest move stays at the end of the line; an older one goes to the middle.
        let anchor: UnitPoint = ply == moves.last?.ply ? .trailing : .center
        withAnimation(isAnimated ? RCMotion.fade.animation(reduceMotion: reduceMotion) : nil) { scroll.scrollTo(ply, anchor: anchor) }
    }

    private func cell(_ move: RCMoveItem) -> some View {
        let isCurrent = move.ply == current
        let isGame = style == .game
        return Button {
            onSelect(move.ply)
        } label: {
            HStack(spacing: RCSpacing.s4) {
                Text(verbatim: move.side == .white || move.ply == moves.first?.ply ? move.text : move.san)
                    .rcTextStyle(isGame ? RCType.move : RCType.moveReview, capped: true)
                if !isGame, let grade = move.grade { RCGradeBadge(grade, size: RCBoardTokens.badgeStrip) }
            }
            .foregroundStyle(isCurrent && isGame ? RCColor.onAccent : RCColor.text)
            .padding(.horizontal, RCSpacing.s6)
            .frame(minWidth: RCSize.touchTarget, maxHeight: .infinity)
            .background(!isCurrent ? .clear : isGame ? RCColor.accent : RCColor.accentSelection, ignoresSafeAreaEdges: [])
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(move.spoken)
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }
}

/// All moves in two columns (`05` §9.5).
public struct RCMoveList: View {
    private let moves: [RCMoveItem]
    private let earlier: [RCMoveItem]
    private let current: Int?
    private let onSelect: @MainActor (Int) -> Void
    @State private var showsAll = false

    /// At most this many plies are drawn at first.
    static let limit = 200

    /// `earlier`: the moves before the start position, from the legend's game. They are blue, cannot be tapped, and
    /// "Game starts here" follows them.
    public init(_ moves: [RCMoveItem], earlier: [RCMoveItem] = [], current: Int?, onSelect: @escaping @MainActor (Int) -> Void) {
        self.moves = moves
        self.earlier = earlier
        self.current = current
        self.onSelect = onSelect
    }

    struct Row: Identifiable, Equatable {
        let number: Int
        var white: RCMoveItem?
        var black: RCMoveItem?
        var id: Int { number }
        /// A move can have its white half before the start position and its black half after it, so the two parts of the
        /// list need numbers of their own.
        var earlierID: Int { -1 - number }
    }

    nonisolated static func rows(_ moves: some Sequence<RCMoveItem>) -> [Row] {
        var rows: [Row] = []
        for move in moves {
            if rows.last?.number != move.number { rows.append(Row(number: move.number)) }
            if move.side == .white { rows[rows.count - 1].white = move } else { rows[rows.count - 1].black = move }
        }
        return rows
    }

    public var body: some View {
        let isCut = !showsAll && moves.count > Self.limit
        LazyVStack(spacing: 0) {
            if isCut {
                RCButton("Show Earlier Moves", kind: .text) { showsAll = true }.frame(minHeight: RCSize.rowMove)
            } else if !earlier.isEmpty {
                ForEach(Self.rows(earlier), id: \.earlierID) { row($0, isEarlier: true) }
                start
            }
            // An odd limit would begin with Black's half of a move.
            ForEach(Self.rows(isCut ? moves.suffix(Self.limit) : moves[...])) { row($0, isEarlier: false).id($0.number) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Moves")
    }

    private func row(_ row: Row, isEarlier: Bool) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: "\(row.number)").rcTextStyle(RCType.rating, capped: true).foregroundStyle(RCColor.textSoft)
                .frame(width: Self.numberWidth, alignment: .leading)
                .accessibilityHidden(true)
            cell(row.white, isEarlier: isEarlier)
            cell(row.black, isEarlier: isEarlier)
        }
        .frame(minHeight: RCSize.rowMove)
        .overlay(alignment: .bottom) { RCRule(RCColor.borderSubtle) }
    }

    private static let numberWidth: CGFloat = 34

    @ViewBuilder private func cell(_ move: RCMoveItem?, isEarlier: Bool) -> some View {
        if let move {
            let isCurrent = move.ply == current && !isEarlier
            let content = HStack(spacing: RCSpacing.s6) {
                Text(verbatim: move.san).rcTextStyle(RCType.move)
                if let grade = move.grade { RCGradeBadge(grade, size: RCBoardTokens.badgeList) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, RCSpacing.s8)
            .frame(maxWidth: .infinity, minHeight: RCSize.rowMove)
            .contentShape(.rect)
            if isEarlier {
                content.foregroundStyle(RCColor.sky500).accessibilityElement().accessibilityLabel(move.spoken)
            } else {
                Button { onSelect(move.ply) } label: {
                    content.foregroundStyle(isCurrent ? RCColor.onAccent : RCColor.text).background(isCurrent ? RCColor.accent : .clear, ignoresSafeAreaEdges: [])
                }
                .buttonStyle(.plain)
                .accessibilityLabel(move.spoken)
                .accessibilityAddTraits(isCurrent ? .isSelected : [])
            }
        } else {
            Text(verbatim: "…").rcTextStyle(RCType.move).foregroundStyle(RCColor.textSoft)
                .padding(.horizontal, RCSpacing.s8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
        }
    }

    private var start: some View {
        HStack(spacing: RCSpacing.s8) {
            dash
            Text(verbatim: "Game starts here").rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.warn).fixedSize()
            dash
        }
        .frame(minHeight: RCSize.buttonSmall)
        .accessibilityElement(children: .combine)
    }

    private var dash: some View {
        Line().stroke(RCColor.warn, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4])).frame(height: RCStroke.hairline)
    }

    private struct Line: Shape {
        func path(in rect: CGRect) -> Path {
            Path { path in
                path.move(to: CGPoint(x: rect.minX, y: rect.midY))
                path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
            }
        }
    }
}
