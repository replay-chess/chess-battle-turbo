import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// A question on the right, its answer on the left.
struct CoachTurnView: View {
    let turn: CoachTurn
    /// What the buttons under the answer do.
    struct Actions {
        var drawing: (title: String, icon: RCIcon, run: @MainActor () -> Void)?
        var listen: (isOn: Bool, run: @MainActor () -> Void)?
        var copy: @MainActor () -> Void = {}
        var report: @MainActor () -> Void = {}
        var retry: (@MainActor () -> Void)?
    }
    let actions: Actions

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if let question = turn.question {
                RCMoveProse(question, style: RCType.body)
                    .foregroundStyle(RCColor.text)
                    .padding(.horizontal, RCSpacing.s12)
                    .padding(.vertical, RCSpacing.s8)
                    .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
                    .padding(.leading, RCSpacing.s48)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .accessibilityLabel("You asked: \(question)")
            }
            if let answer = turn.answer {
                HStack(alignment: .top, spacing: RCSpacing.sheetGap) {
                    RCCoachMark()
                    CoachAnswerView(answer: answer, actions: actions).padding(.top, RCSpacing.s2)
                }
            }
        }
    }
}

private struct CoachAnswerView: View {
    let answer: CoachAnswer
    let actions: CoachTurnView.Actions

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if answer.isReplay, !answer.sentences.isEmpty { caption("Same answer as before") }
            if !answer.sentences.isEmpty {
                CoachSentences(sentences: answer.sentences).foregroundStyle(RCColor.text).transition(.opacity)
            }
            switch answer.state {
            case .thinking(let label): thinking(label ?? "Thinking…")
            case .writing: thinking("Writing…")
            case .rechecking: thinking("Re-checking the answer")
            case .fallback(let fallback):
                let text = CoachText.fallback(fallback.text)
                RCMoveProse(text.line).foregroundStyle(RCColor.text)
                if let line = fallback.engineLine, let first = line.san.first, !text.line.contains(first) {
                    Text(verbatim: CoachText.line(line)).rcTextStyle(RCType.move).foregroundStyle(RCColor.text)
                }
                if let reason = text.reason { Text(verbatim: reason).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            case .failed(let note): Text(verbatim: note).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            case .complete:
                if answer.isVerified { verified }
            case .stopped: caption("Stopped")
            }
            if !answer.isWorking { buttons }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .rcAnimation(RCMotion.fade, value: answer.sentences.count)
    }

    private func thinking(_ label: String) -> some View {
        HStack(spacing: RCSpacing.s8) {
            RCSpinner()
            Text(verbatim: label).rcTextStyle(RCType.ui)
        }
        .foregroundStyle(RCColor.textSoft)
        .frame(minHeight: RCSize.avatarXS - RCSpacing.s2)
        .accessibilityElement(children: .combine)
    }

    private func caption(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
    }

    private var verified: some View {
        HStack(spacing: RCSpacing.s4) {
            RCIcon.selected.view(size: RCSize.iconTag, weight: .bold)
            Text("Verified").rcTextStyle(RCType.tag)
        }
        .foregroundStyle(RCColor.good)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Checked with the engine")
    }

    private var buttons: some View {
        RCFlow(spacing: RCSpacing.s4) {
            if let retry = actions.retry { RCButton("Try Again", icon: .retry, kind: .control, size: .small, action: retry) }
            if let drawing = actions.drawing { RCButton(drawing.title, icon: drawing.icon, kind: .control, size: .small, action: drawing.run) }
            if !answer.sentences.isEmpty {
                if let listen = actions.listen {
                    RCIconButton(listen.isOn ? .stop : .listen, label: listen.isOn ? "Stop Reading" : "Listen", kind: .ghost, size: .small, action: listen.run)
                }
                RCIconButton(.copy, label: "Copy Answer", kind: .ghost, size: .small, action: actions.copy)
            }
            if answer.ref != nil {
                RCIconButton(.report, label: "Report This Answer", kind: .ghost, size: .small, action: actions.report)
                    .accessibilityIdentifier("report-answer")
            }
        }
        .padding(.leading, -RCSpacing.s4)
    }
}

/// The sentences as one paragraph, their moves in mono. What was checked about each move is told to VoiceOver.
private struct CoachSentences: View {
    let sentences: [CoachAnswer.Sentence]

    var body: some View {
        let pawns = Set(sentences.flatMap(\.checks).map { MoveText.bare($0.san) }.filter { $0.count == 2 })
        RCMoveProse(sentences.map(\.text).joined(separator: " "), pawnMoves: pawns)
            .textSelection(.enabled)
            .accessibilityHint(checks)
    }

    private var checks: String {
        let moves = sentences.flatMap(\.checks)
        return moves.isEmpty ? "" : "Checked moves: " + moves.map(\.san).joined(separator: ", ")
    }
}
