import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// One item at a time: the position, a hint, the solution, the grade (07 §7).
struct RunnerView: View {
    let model: RunnerModel
    let session: SessionModel
    let chooseTheme: @MainActor () -> Void
    @State private var showsMenu = false
    @State private var afterMenu: (@MainActor () -> Void)?
    @State private var asksCoach = false
    @AccessibilityFocusState private var statusFocus: Bool
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Train") { navigator.pop() }, title: model.title) {
                if model.isPuzzles {
                    RCIconButton(.themes, label: "Choose a theme", kind: .ghost, isLoading: session.isSwitching) { chooseTheme() }
                }
            }
            TrainerLayout(status: status, stage: stage, line: gameLine, sheet: sheet, bar: bar, showsGrades: model.isGraded)
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task {
            services.sounds.prepare()
            model.tell = { news in toast(news) }
            await model.listen()
        }
        .onDisappear { model.leave() }
        .onChange(of: model.item?.itemId) { statusFocus = true }
        .rcSheet(isPresented: $showsMenu, title: "Options", onClosed: { afterMenu?() }) { menu }
        .rcDialog(
            isPresented: $asksCoach, title: "Analyse With the Coach?", message: "This shows the answer. Continue?", confirm: "Continue", isDanger: false
        ) {
            model.showSolution()
            openCoach()
        }
    }

    // MARK: Status

    /// Its text grows only a little: at the largest sizes the board would leave the screen. The card under the board says the
    /// same in full size.
    private func status(_ room: TrainerRoom) -> some View {
        let isLarge = textSize.isAccessibilitySize
        let layout = isLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s2)) : AnyLayout(HStackLayout(alignment: .top, spacing: RCSpacing.s12))
        return VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: model.status).rcTextStyle(RCType.uiStrong.withSize(20), capped: true).foregroundStyle(statusColor)
                .lineLimit(isLarge ? nil : 1)
                .contentTransition(.opacity)
                .accessibilityFocused($statusFocus)
                .accessibilityAddTraits(.updatesFrequently)
                .accessibilityIdentifier("trainer-status")
            if !model.isDone {
                layout {
                    if let item = model.item {
                        Text(verbatim: "\(item.theme.label) · \(item.sourceLabel)").textCase(.uppercase).rcTextStyle(RCType.axis, capped: true)
                            .foregroundStyle(RCColor.textSoft).lineLimit(isLarge ? nil : room.isShort ? 1 : 2)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    let line = model.streakLine
                    Text(verbatim: line.text).rcTextStyle(RCType.rating.withSize(11), capped: true)
                        .foregroundStyle(line.isReset ? RCColor.bad : RCColor.textSoft)
                        .fixedSize(horizontal: !isLarge, vertical: false)
                        .accessibilityIdentifier("trainer-streak")
                }
            }
        }
        .padding(.bottom, RCSpacing.s4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var statusColor: Color {
        switch model.run?.phase {
        case .wrong: RCColor.bad
        case .graded: model.run?.solutionShown == true ? RCColor.text : RCColor.good
        default: RCColor.text
        }
    }

    // MARK: Board

    private func stage(_ room: TrainerRoom) -> some View {
        ZStack {
            if model.run != nil {
                RCBoardView(model.board, look: .live, label: boardLabel) { event in
                    switch event {
                    case .move(let move): model.play(move)
                    default: break
                    }
                }
                .accessibilityIdentifier("trainer-board")
            } else if model.waitsForMore {
                RCColor.fill.overlay { RCSpinner(size: 24) }
            } else if let last = model.items.last {
                // The session is over: the last position rests behind the results.
                RCBoardPicture(BoardModel(fen: last.fen, orientation: last.orient, isDimmed: true), look: .live, label: "The last position of this session")
                    .opacity(0.5)
            }
        }
    }

    /// The position, never the answer.
    private var boardLabel: String {
        guard let run = model.run, let item = model.item else { return "Board" }
        return "\(item.theme.label). You play \(run.puzzle.side.name)."
    }

    @ViewBuilder private func gameLine() -> some View {
        if let item = model.item, let context = item.context, let side = model.run?.puzzle.side {
            let layout =
                textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s4)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
            layout {
                Text(verbatim: "You play \(side.name)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, alignment: .leading)
                RCButton("See It in Your Game", kind: .text) { seeInGame(context) }
            }
        }
    }

    // MARK: Sheet

    @ViewBuilder private func sheet(_ room: TrainerRoom) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
            if model.isDone {
                DoneBlock(
                    text: model.doneText, isSaving: model.hasUnsent, note: model.ranDry ? "No more puzzles right now." : nil, isEnding: model.isEnding,
                    isRestarting: session.isSwitching, summary: { end(.done) },
                    again: model.graded > 0 && !model.isPractice ? startAgain : nil)
            } else if let run = model.run, let item = model.item {
                if room.isShort, model.isGraded {
                    grades(run, item, room)
                    coach(run)
                } else {
                    coach(run)
                    // After a miss or the solution, Again is suggested, not Hard.
                    if let note = run.hintNote, !run.record.failed {
                        Text(verbatim: note).rcTextStyle(RCType.tag).foregroundStyle(RCColor.warn)
                    }
                    if model.isGraded { grades(run, item, room) } else if !model.isPuzzles { fromYourGame(run, item, room) }
                }
            }
        }
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: model.run?.phase)
    }

    @ViewBuilder private func coach(_ run: PuzzleRun) -> some View {
        if let note = run.note {
            CoachNote(text: note.text, tone: note.tone == .good ? .good : note.tone == .bad ? .bad : .neutral, isVerified: note.verified)
                .transition(.opacity)
        }
    }

    private func grades(_ run: PuzzleRun, _ item: TrainItem, _ room: TrainerRoom) -> some View {
        GradeBar(
            previews: item.preview, suggested: TrainGrade(rawValue: run.record.suggested.rawValue) ?? .good, note: run.gradeNote,
            isBusy: model.isGrading
        ) { grade in Task { await model.grade(grade) } }
        .id(TrainerLayoutMark.grades)
    }

    @ViewBuilder private func fromYourGame(_ run: PuzzleRun, _ item: TrainItem, _ room: TrainerRoom) -> some View {
        if let context = item.context {
            RCCard(padding: .compact) {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    SectionLabel("From your game")
                    Text(verbatim: context.gameLabel).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                    let grade = TrainText.grade(context.judgement)
                    HStack(spacing: RCSpacing.s6) {
                        RCGradeBadge(grade)
                        Text(verbatim: "You played \(context.playedSan) · \(grade.label)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
                    }
                    Text(verbatim: run.hasTried ? context.costText : "Best move hidden until you try.")
                        .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        if let preview = item.preview, !room.isShort {
            Text(verbatim: "Solved first try: back in \(preview.good.label). Missed: back in under 10 minutes.")
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
    }

    // MARK: Bar

    @ViewBuilder private func bar() -> some View {
        if let run = model.run {
            TrainerBar {
                switch run.phase {
                case .graded:
                    Text(verbatim: "Grade it above to get the next \(model.isPuzzles ? "puzzle" : "position")")
                        .rcTextStyle(RCType.overline, capped: true).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                case .wrong:
                    RCButtonRow {
                        RCButton("Try Again", icon: .undo, size: .large, fills: true) { model.tryAgain() }
                            .accessibilityIdentifier("trainer-try-again")
                        RCButton("Solution", kind: .secondary, size: .large, fills: true) { model.showSolution() }
                    }
                default:
                    HStack(spacing: RCSpacing.s8) {
                        let hint = run.hintButton
                        RCButton(hint.label, icon: .hint, kind: .secondary, size: .large, fills: true) { model.hint() }
                            .disabled(!hint.isEnabled)
                            .accessibilityIdentifier("trainer-hint")
                        RCIconButton(.more, label: "More: solution, skip, end session", size: .large) {
                            afterMenu = nil
                            showsMenu = true
                        }
                            .accessibilityIdentifier("trainer-more")
                    }
                }
            }
        }
    }

    // MARK: Menu

    private var menu: some View {
        VStack(spacing: 0) {
            menuRow("Show Solution", .showSolution) { model.showSolution() }
                .disabled(model.isGraded || model.run?.phase == .solution)
            menuRow("Skip for Today", .stepForward) { model.skip() }
            if let context = model.item?.context {
                menuRow("See It in Your Game", .tabReview) { seeInGame(context) }
                if services.session.flag("coach") {
                    menuRow("Analyse With the Coach", .askCoach) { if model.isGraded { openCoach() } else { asksCoach = true } }
                }
            }
            menuRow("Report a Problem", .report) { report() }
            menuRow("End Session", .stop) { end(.user) }
        }
    }

    /// Runs when the sheet has left: only one thing at a time can be presented.
    private func menuRow(_ title: String, _ icon: RCIcon, _ run: @escaping @MainActor () -> Void) -> some View {
        RCMenuRow(title, icon: icon) {
            afterMenu = run
            showsMenu = false
        }
    }

    // MARK: Actions

    private func seeInGame(_ context: TrainItem.Context) { navigator.push(.review(ReviewLink(ref: context.gameRef, ply: context.gamePly))) }

    private func openCoach() {
        guard let context = model.item?.context else { return }
        navigator.push(.coach(CoachLink(gameRef: context.gameRef, ply: context.gamePly, explain: true, from: .bank)))
    }

    private func report() {
        guard let item = model.item else { return }
        if let card = item.cardRef, card.hasPrefix("m_") {
            navigator.present(.report(.mistake(ref: card, fen: item.fen)))
        } else if let puzzle = item.puzzleId {
            navigator.present(.report(.puzzle(id: puzzle, fen: item.fen)))
        }
    }

    private func startAgain() {
        Task {
            await session.change(to: .practice(from: model.session.ref), words: "Couldn’t start a practice session. Try again.") {
                toasts?.show($0, kind: .error)
            }
        }
    }

    private func end(_ reason: SessionEndReason) {
        Task {
            switch await model.end(reason) {
            case .summary(let graded): navigator.replace(.trainSummary(ref: model.session.ref, graded: graded))
            case .leave: navigator.pop()
            case .offline:
                if reason == .user { navigator.pop() } else {
                    toasts?.show("Needs a connection. Your answers are safe on this device.", kind: .warning)
                }
            }
        }
    }

    private func toast(_ news: RunnerNews) {
        switch news {
        case .comesBack(let text): toasts?.show(RCToast(text, id: "trainer", seconds: 3))
        case .milestone(let text): toasts?.show(text, kind: .achievement)
        case .skippedBroken: toasts?.show("Skipped a position we couldn’t load.", kind: .warning)
        case .notSkipped: toasts?.show("Couldn’t skip that position. It stays due.", kind: .error)
        case .notSaved: toasts?.show("Couldn’t save your answer. Try again.", kind: .error)
        }
    }
}
