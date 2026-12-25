import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The opening page below a drill, so that "Study the Ideas" goes back to it instead of opening it twice.
@MainActor
enum DrillOrigin {
    static var opening: String?
}

/// LN11: a drill on its own screen.
struct DrillScreen: View {
    let slug: String
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var page = Loader<OpeningPage>()
    @State private var model: DrillModel?

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back", action: { navigator.pop() }), title: model?.line == nil ? "Opening Drill" : model?.title) {
                EmptyView()
            }
            if let model, model.run != nil {
                DrillStage(model: model, study: study)
            } else {
                LearnPage { fallback }
            }
        }
        .catalogTask(slug, services.session.me?.catalogVersion) { await load() }
        .onChange(of: page.value, initial: true) {
            guard let opening = page.value else { return }
            let model = model ?? DrillModel(services)
            model.start(opening)
            self.model = model
        }
    }

    @ViewBuilder private var fallback: some View {
        if model?.isTooShort == true {
            RCEmptyState(
                "This Line Is Too Short to Drill", message: "Step through it instead, and drill one that goes on from here.",
                art: .entryOpenings, primary: .init("Study the Ideas", run: study))
        } else if let error = page.error {
            if error.code == .notFound {
                RCEmptyState(
                    "We Couldn’t Find That Opening", message: "It may have moved. Search the catalogue by name, ECO code or moves.",
                    art: .error404, primary: .init("Browse Openings") { navigator.replace(.openings) })
            } else {
                LoadFailure(title: "The Drill Didn’t Load", message: "Something went wrong on our side. Try again in a moment.")
                    .view(error) { await load(reload: true) }
            }
        } else {
            DrillSkeleton()
        }
    }

    private func study() {
        if DrillOrigin.opening == slug { navigator.pop() } else { navigator.replace(.opening(slug: slug)) }
    }

    private func load(reload: Bool = false) async {
        await page.load(.opening(slug, version: services.session.me?.catalogVersion), from: services.api, reload: reload)
    }
}

struct DrillSkeleton: View {
    @Environment(\.learnWidth) private var width
    var body: some View {
        RCSkeletonGroup {
            RCSkeleton(height: max(RCSize.minBoard, min(width, 420))).padding(.vertical, RCSize.playerBar)
            RCSkeleton(width: 220, height: 14).padding(.horizontal, RCSpacing.screenMargin)
            RCSkeleton(height: 56).padding(.horizontal, RCSpacing.screenMargin)
        }
    }
}

/// The board of a drill, the words beside it and its two buttons.
struct DrillStage: View {
    let model: DrillModel
    let study: @MainActor () -> Void
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var size = CGSize.zero

    private struct Tick: Hashable {
        let number, ply: Int
        let isWrong, isActive: Bool
    }

    private var isWide: Bool { size.width >= 700 && !textSize.isAccessibilitySize }

    /// On a short phone the board leaves room for the words.
    private var board: CGFloat {
        if isWide { return min(RCSize.maxBoardReview, size.width * 0.52, max(RCSize.minBoard, size.height - 180)) }
        return max(RCSize.minBoard, min(size.width, textSize.isAccessibilitySize ? size.width : size.height - 290))
    }

    var body: some View {
        LearnPage {
            if let run = model.run, size.width > 0 {
                if isWide {
                    HStack(alignment: .top, spacing: RCSpacing.s32) {
                        stage(run).frame(width: board)
                        VStack(alignment: .leading, spacing: RCSpacing.s20) {
                            words(run)
                            RCButtonRow(main: 0) { buttons(run) }
                        }
                        .padding(.top, RCSize.playerBar)
                    }
                    .padding(RCSpacing.screenMargin)
                    .frame(maxWidth: 1080)
                    .frame(maxWidth: .infinity)
                } else {
                    stage(run)
                    words(run).padding(RCSpacing.screenMargin)
                }
            }
        } bottom: {
            if let run = model.run, !isWide { LearnActions { buttons(run) } }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .task(id: Tick(number: model.number, ply: model.run?.ply ?? 0, isWrong: model.run?.wrong != nil, isActive: isActive)) {
            guard isActive, let wait = model.run?.wait else { return }
            try? await Task.sleep(for: wait)
            if !Task.isCancelled { model.advance() }
        }
        .onChange(of: model.words) { say(model.words) }
        .onChange(of: model.closing) { if let closing = model.closing { say(closing) } }
    }

    private func say(_ text: String) {
        if !text.isEmpty { AccessibilityNotification.Announcement(text).post() }
    }

    // MARK: The board

    private func stage(_ run: OpeningRun) -> some View {
        let side = run.line.side
        return VStack(spacing: 0) {
            bar(side.opposite.name, note: "replies automatically", end: nil)
            RCBoardView(BoardModel(run.board, orientation: side), label: "Board. You are \(side.name).") { event in
                if case .move(let move) = event { model.play(move.uci) }
            }
            .frame(width: board, height: board)
            .frame(maxWidth: .infinity)
            bar("You", note: side.name, end: "Move \(run.ply) of \(run.line.moves.count)")
            if voiceOver, run.isMembersTurn {
                RCMoveField(fen: run.board.fen) { model.play($0.uci) }.padding(RCSpacing.screenMargin)
            }
        }
    }

    private func bar(_ name: String, note: String, end: String?) -> some View {
        RCActionLine(alignment: .firstTextBaseline, rowSpacing: 0) {
            Text("\(Text(verbatim: name).font(RCType.uiStrong.font).foregroundStyle(RCColor.text)) \(Text(verbatim: "· \(note)"))")
                .rcTextStyle(RCType.ui)
        } actions: {
            if let end { Text(verbatim: end).rcTextStyle(RCType.rating).accessibilityIdentifier("drill-count") }
        }
        .foregroundStyle(RCColor.textSoft)
        .padding(.horizontal, isWide ? 0 : RCSpacing.screenMargin)
        .frame(minHeight: RCSize.playerBarCompact)
    }

    // MARK: The words

    private func words(_ run: OpeningRun) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                RCProgressBar(Double(run.progress.done) / Double(max(1, run.progress.total)), label: run.progressLabel)
                Text(verbatim: run.progressLabel).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
            }
            if let closing = model.closing {
                closed(closing, run)
            } else {
                let isNew = run.ply == 0 && run.notice == nil
                if isNew {
                    Text(verbatim: model.instruction).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                    // Before the words about the opening: on a phone these may end below the bar, and the link must not.
                    link(run.line)
                }
                Text(verbatim: model.words).rcTextStyle(RCType.body)
                    .foregroundStyle(run.notice == nil ? RCColor.text : RCColor.bad)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("drill-words")
                if run.ply == 0, !isNew { link(run.line) }
            }
        }
        .frame(maxWidth: 560, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func link(_ line: OpeningLine) -> some View {
        RCFlow(spacing: RCSpacing.s4) {
            Text(verbatim: "New to this line?").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            RCButton("Step Through the \(line.name.curly) First", kind: .text, action: study)
        }
    }

    @ViewBuilder private func closed(_ text: String, _ run: OpeningRun) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: text).rcTextStyle(RCType.bodyLarge).foregroundStyle(RCColor.text)
                .accessibilityIdentifier("drill-complete")
            Text(verbatim: result(run)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            if !run.idea.isEmpty {
                Text(verbatim: run.idea.curly).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
        }
    }

    /// "No mistakes · no hints"
    private func result(_ run: OpeningRun) -> String {
        let mistakes = run.mistakes == 0 ? "No mistakes" : LearnText.count(run.mistakes, "wrong move")
        let hints = run.hintsUsed == 0 ? "no hints" : "\(LearnText.count(run.hintsUsed, "move")) shown"
        return "\(mistakes) · \(hints)"
    }

    // MARK: The buttons

    @ViewBuilder private func buttons(_ run: OpeningRun) -> some View {
        if run.isComplete {
            switch model.save {
            case .needsMembership(let visitor):
                RCButton(visitor.label("", to: "Save Lines"), size: .large, fills: true) { join(visitor) }
            case .saving:
                RCButton("Saving…", size: .large, fills: true, isLoading: true) {}
            case .failed:
                RCButton("Try Again", icon: .retry, size: .large, fills: true) { Task { await model.retry() } }
            case .saved, .waiting, .notKept, nil:
                RCButton("Study the Ideas", size: .large, fills: true, action: study)
            }
            RCButton("Again", icon: .reload, kind: .secondary, size: .large, fills: true) { model.restart() }
                .accessibilityIdentifier("drill-again")
        } else {
            RCButton("Show the Move", icon: .hint, size: .large, fills: true) { model.showMove() }
                .disabled(!run.isMembersTurn || run.showsMove)
                .accessibilityIdentifier("drill-show")
            RCButton("Restart", kind: .secondary, size: .large, fills: true) { model.restart() }
                .disabled(run.ply == 0 && run.mistakes == 0 && run.hintsUsed == 0)
                .accessibilityIdentifier("drill-restart")
        }
    }

    private func join(_ visitor: Visitor) {
        if visitor == .out {
            navigator.present(.signIn)
        } else {
            navigator.showPaywall(services.session.me?.entitlement.paywallReason ?? .expired)
        }
    }
}
