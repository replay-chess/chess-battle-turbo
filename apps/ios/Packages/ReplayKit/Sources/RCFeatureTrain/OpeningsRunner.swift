import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The member's opening lines that are due (07 §7.10): play the moves from memory, then a grade.
@MainActor @Observable
final class OpeningsModel {
    let session: TrainSession
    private(set) var index: Int
    private(set) var run: OpeningRun?
    private(set) var isDone = false
    private(set) var isGrading = false
    private(set) var isEnding = false
    private(set) var graded: Int
    private(set) var jumps = true
    @ObservationIgnored var say: (RunnerNews) -> Void = { _ in }

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let sleep: (Duration) async throws -> Void
    @ObservationIgnored private var note: SessionNote
    @ObservationIgnored private var timer: Task<Void, Never>?

    init(_ session: TrainSession, _ services: AppServices, sleep: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.session = session
        self.services = services
        self.sleep = sleep
        let note = SessionNote.load(session.ref, services)
        self.note = note
        let start = note.resume(session).index
        (index, graded) = (start, start)
        show()
    }

    var item: TrainItem? { session.items[safe: index] }
    var title: String { "Opening lines · \(min(index + 1, session.items.count)) of \(session.items.count)" }

    var status: String {
        guard let run else { return "Session done" }
        if run.isComplete { return "Line complete." }
        if run.wrong != nil { return "Not the line." }
        return run.isMembersTurn ? "Your move" : "\(run.line.side.opposite.name) replies…"
    }

    var board: BoardModel {
        guard let run else { return BoardModel(fen: FEN.initial) }
        return TrainerBoard.model(run.board, orientation: run.line.side, jumps: jumps)
    }

    /// Clean: Good. Anything else: Again, so that it comes back today.
    var suggestion: (grade: TrainGrade, note: String) {
        guard let result = run?.result else { return (.good, "") }
        guard result.mistakes + result.hintsUsed > 0 else { return (.good, "Clean run. Good is suggested.") }
        let wrong = "\(result.mistakes) wrong \(TrainText.plural(result.mistakes, "move"))"
        let shown = "\(result.hintsUsed) shown \(TrainText.plural(result.hintsUsed, "move"))"
        let parts = [result.mistakes > 0 ? wrong : nil, result.hintsUsed > 0 ? shown : nil].compactMap { $0 }
        return (.again, "\(parts.joined(separator: " and ")). Again is suggested.")
    }

    private func show() {
        timer?.cancel()
        while let item {
            guard let drill = item.opening,
                let line = OpeningLine(
                    name: drill.name, startFEN: drill.startFen, moves: drill.plies.uci, ideas: drill.ideas, intro: drill.intro, side: drill.userColor)
            else {
                say(.skippedBroken)
                index += 1
                continue
            }
            run = OpeningRun(line, at: Milliseconds(services.clock.nowMs))
            jumps = true
            goOn()
            return
        }
        run = nil
        isDone = true
        Task { [services] in await services.outbox.flush() }
    }

    private func goOn() {
        timer?.cancel()
        guard let wait = run?.wait else { return }
        timer = Task { [weak self, sleep] in
            guard (try? await sleep(wait)) != nil, !Task.isCancelled else { return }
            self?.advance()
        }
    }

    private func advance() {
        guard var next = run else { return }
        let before = next.ply
        next.advance(at: Milliseconds(services.clock.nowMs))
        jumps = false
        run = next
        if next.ply > before { services.sounds.play(SoundCue(next.line.moves[next.ply - 1]), gain: 0.7) }
        goOn()
    }

    func play(_ move: BoardMove) {
        guard var next = run, next.isMembersTurn else { return }
        let ply = next.ply
        guard let verdict = next.play(move.uci, at: Milliseconds(services.clock.nowMs)) else { return }
        jumps = false
        run = next
        if verdict.isRight {
            services.sounds.play(SoundCue(next.line.moves[ply]))
            services.haptics.play(next.isComplete ? .answerCorrect : .moveLanded)
        } else {
            services.sounds.play(.illegal)
            services.haptics.play(.answerWrong)
        }
        goOn()
    }

    func showMove() {
        guard run?.isMembersTurn == true, run?.showsMove == false else { return }
        run?.showMove()
        services.haptics.play(.select)
    }

    func grade(_ grade: TrainGrade) async {
        guard !isGrading, let item, let result = run?.result else { return }
        isGrading = true
        defer { isGrading = false }
        let attempt = TrainAttempt(
            sessionRef: session.ref, item: item, solved: result.hintsUsed == 0, firstTry: result.mistakes + result.hintsUsed == 0,
            hintsUsed: result.hintsUsed, wrongMoves: [], solutionShown: result.hintsUsed > 0, timeMs: Int(result.time), grade: grade,
            suggestedGrade: suggestion.grade, reviewedAt: services.clock.now)
        do { try await services.outbox.enqueue(OutboxEntry(attempt)) } catch { return say(.notSaved) }
        services.haptics.play(.select)
        note.steps.append(.init(itemId: item.itemId, grade: grade))
        note.save(services)
        graded += 1
        if let back = item.preview?[grade] { say(.comesBack(RunnerModel.interval(back.label))) }
        Task { [services] in
            await services.outbox.flush()
            await services.api.markStale(RunnerModel.stale)
        }
        index += 1
        show()
    }

    var hasUnsent: Bool { services.outbox.pendingCount > 0 }

    func end(_ reason: SessionEndReason) async -> RunnerModel.Exit {
        isEnding = true
        defer { isEnding = false }
        await services.outbox.flush()
        var isConnected = true
        do throws(APIError) {
            let summary = try await services.api.value(.endSession(session.ref, reason))
            await services.api.keep(summary, as: .sessionSummary(session.ref))
        } catch { isConnected = !error.isConnectivity }
        await services.api.markStale(RunnerModel.stale)
        if graded == 0 { return .leave }
        return isConnected ? .summary(graded: graded) : .offline
    }

    func leave() {
        timer?.cancel()
        Task { [services] in await services.outbox.flush() }
    }
}

struct OpeningsView: View {
    let model: OpeningsModel
    @AccessibilityFocusState private var statusFocus: Bool
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Train") { navigator.pop() }, title: model.title) { EmptyView() }
            TrainerLayout(status: status, stage: stage, line: progress, sheet: sheet, bar: bar, showsGrades: model.run?.isComplete == true)
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { services.sounds.prepare() }
        .onAppear { model.say = { toast($0) } }
        .onDisappear { model.leave() }
        .onChange(of: model.item?.itemId) { statusFocus = true }
    }

    private func status(_ room: TrainerRoom) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: model.status).rcTextStyle(RCType.uiStrong.withSize(20), capped: true)
                .foregroundStyle(model.run?.isComplete == true ? RCColor.good : model.run?.wrong != nil ? RCColor.bad : RCColor.text)
                .accessibilityFocused($statusFocus)
                .accessibilityIdentifier("trainer-status")
            if let item = model.item, !model.isDone {
                Text(verbatim: item.sourceLabel).textCase(.uppercase).rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft)
                    .lineLimit(room.isShort ? 1 : 2)
            }
        }
        .padding(.bottom, RCSpacing.s4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func stage(_ room: TrainerRoom) -> some View {
        ZStack {
            if let run = model.run {
                RCBoardView(model.board, look: .live, label: "\(run.line.name). You play \(run.line.side.name).") { event in
                    if case .move(let move) = event { model.play(move) }
                }
            } else {
                RCBoardPicture(BoardModel(fen: FEN.initial, isDimmed: true), look: .live, label: "The lines are done").opacity(0.5)
            }
        }
    }

    @ViewBuilder private func progress() -> some View {
        if let run = model.run {
            HStack {
                Text(verbatim: "You play \(run.line.side.name)").rcTextStyle(RCType.ui)
                Spacer(minLength: RCSpacing.s8)
                Text(verbatim: run.progressLabel).rcTextStyle(RCType.rating)
            }
            .foregroundStyle(RCColor.textSoft)
        }
    }

    @ViewBuilder private func sheet(_ room: TrainerRoom) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
            if model.isDone {
                DoneBlock(
                    text: "Session done · \(model.graded) of \(model.session.items.count) graded. Next reviews are scheduled.", isSaving: model.hasUnsent,
                    isEnding: model.isEnding, summary: { end(.done) })
            } else if let run = model.run {
                Text(verbatim: run.line.name).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                if let notice = run.notice { CoachNote(text: notice, tone: run.wrong != nil ? .bad : .neutral) }
                if run.isComplete {
                    let suggestion = model.suggestion
                    GradeBar(
                        previews: model.item?.preview, suggested: suggestion.grade, note: suggestion.note, isBusy: model.isGrading
                    ) { grade in Task { await model.grade(grade) } }
                    .id(TrainerLayoutMark.grades)
                } else if !run.idea.isEmpty {
                    Text(verbatim: run.idea).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
            }
        }
    }

    @ViewBuilder private func bar() -> some View {
        if let run = model.run {
            TrainerBar {
                if run.isComplete {
                    Text("Grade it above to get the next line").rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.textSoft)
                } else {
                    RCButtonRow {
                        RCButton(run.showsMove ? "Move Shown" : "Show Move", icon: .hint, kind: .secondary, size: .large, fills: true) { model.showMove() }
                            .disabled(run.showsMove || !run.isMembersTurn)
                        RCButton("End Session", kind: .secondary, size: .large, fills: true, isLoading: model.isEnding) { end(.user) }
                    }
                }
            }
        }
    }

    private func end(_ reason: SessionEndReason) {
        Task {
            switch await model.end(reason) {
            case .summary(let graded): navigator.replace(.trainSummary(ref: model.session.ref, graded: graded))
            case .leave: navigator.pop()
            case .offline: toasts?.show("Needs a connection. Your answers are safe on this device.", kind: .warning)
            }
        }
    }

    private func toast(_ news: RunnerNews) {
        switch news {
        case .comesBack(let text): toasts?.show(RCToast(text, id: "trainer", seconds: 3))
        case .milestone(let text): toasts?.show(text, kind: .achievement)
        case .skippedBroken: toasts?.show("Skipped a line we couldn’t load.", kind: .warning)
        case .notSkipped, .notSaved: toasts?.show("Couldn’t save your answer. Try again.", kind: .error)
        }
    }
}
