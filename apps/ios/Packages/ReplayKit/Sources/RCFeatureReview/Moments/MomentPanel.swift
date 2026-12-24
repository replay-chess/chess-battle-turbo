import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// RV3, under the board: the coach's question, the person's plan, and after the answer what was better and why.
struct MomentPanel: View {
    let walk: MomentWalk
    let canAsk: Bool
    let onAsk: @MainActor () -> Void
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        let run = walk.run
        header
        if run.isAsking {
            CoachBlock(walk.moment.ask)
            if let note = run.note {
                ReviewNote(tone: .bad) { RCMoveProse(note, style: RCType.buttonSecondary).foregroundStyle(RCColor.text) }
                    .accessibilityAddTraits(.updatesFrequently)
            }
            plans
        } else {
            answer
        }
    }

    private var header: some View {
        HStack(spacing: RCSpacing.s12) {
            Text(verbatim: walk.header).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: RCSpacing.s4) {
                ForEach(walk.moments.indices, id: \.self) { index in
                    Rectangle()
                        .fill(index == walk.index ? RCColor.accent : walk.isAnswered(index) ? RCColor.textSoft : RCColor.borderStrong)
                        .frame(width: index == walk.index ? 28 : 18, height: 3)
                }
            }
            .accessibilityHidden(true)
        }
    }

    // MARK: Asking

    private var plans: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text("Play your move on the board, or pick your plan").rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
            RCFlow {
                ForEach(PlanIntent.allCases, id: \.self) { intent in
                    RCChip(Self.title(intent), isOn: walk.plan == intent) { walk.pick(intent) }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("What were you considering?")
            if let plan = walk.plan, let text = walk.moment.planText(plan) {
                ReviewNote(tone: .plain) { RCMoveProse(text, style: RCType.buttonSecondary).foregroundStyle(RCColor.text) }
            }
        }
    }

    static func title(_ intent: PlanIntent) -> String {
        switch intent {
        case .attack: "Attack"
        case .defend: "Defend"
        case .trade: "Trade"
        case .improve: "Improve a Piece"
        case .unsure, .unknown: "Not Sure"
        }
    }

    // MARK: Answered

    @ViewBuilder private var answer: some View {
        let run = walk.run
        if let note = run.note {
            ReviewNote(tone: .good) { RCMoveProse(note, style: RCType.buttonSecondary).foregroundStyle(RCColor.text) }
        }
        CoachBlock(walk.moment.why, pawnMoves: [walk.moment.playedSan, walk.moment.bestSan])
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            fact(run.moment.judgement.grade, run.playedLine)
            fact(.best, "Best was \(run.moment.bestSAN)\(run.board.arrow == nil ? "" : " · green arrow")")
        }
        if case .line = run.phase { lineText }
        ButtonRow {
            RCButton(run.wait == nil && isShowingLine ? "Replay Line" : "Show Line", icon: .playMoves, kind: .secondary, isLoading: false) {
                walk.showLine(atOnce: reduceMotion)
            }
            if canAsk { RCButton("Ask About This Move", icon: .askCoach, kind: .secondary, action: onAsk) }
        }
        if walk.showsBank {
            let ply = walk.moment.ply
            RCCheckbox(
                "Add this position to my Mistake Bank", isOn: Binding(get: { walk.inBank[ply] ?? false }, set: { walk.setInBank($0) }))
        }
    }

    private var isShowingLine: Bool { if case .line = walk.run.phase { true } else { false } }

    private func fact(_ grade: RCMoveGrade, _ text: String) -> some View {
        HStack(alignment: .center, spacing: RCSpacing.s8) {
            RCGradeBadge(grade)
            RCMoveProse(text, style: RCType.buttonSecondary, pawnMoves: [walk.moment.playedSan, walk.moment.bestSan]).foregroundStyle(RCColor.text)
        }
        .accessibilityElement(children: .combine)
    }

    /// The engine's line: what was played on the board in full colour, the rest soft.
    private var lineText: some View {
        let sans = walk.moment.lineSan.split(separator: " ").map(String.init)
        let played: Int = if case .line(let count) = walk.run.phase { count } else { 0 }
        return Text(
            sans.enumerated().reduce(into: AttributedString()) { whole, item in
                var word = AttributedString((item.offset == 0 ? "" : " ") + item.element)
                word.foregroundColor = item.offset < played ? RCColor.text : RCColor.textSoft.opacity(0.7)
                whole += word
            }
        )
        .rcTextStyle(RCType.move)
        .accessibilityLabel("Best line: \(sans.joined(separator: " "))")
    }
}
