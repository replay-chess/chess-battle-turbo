import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// LN6: a narrated game that stops where the member has to find the legend's move.
struct LessonScreen: View {
    let slug: String
    let from: LessonSource?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.scenePhase) private var phase
    @State private var model: LessonModel?
    @State private var showsStory = false

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back", action: { navigator.pop() }), title: title) {
                if model?.player != nil {
                    RCIconButton(.tabLearn, label: "The Story of the Game", kind: .ghost) { openStory() }
                        .accessibilityIdentifier("lesson-story")
                }
            }
            if let model, let player = model.player, let lesson = model.lesson {
                LessonStage(model: model, lesson: lesson, player: player, finish: finish)
            } else if let error = model?.error {
                ScrollView { failure(error) }
            } else {
                LearnPage { LessonSkeleton() }
            }
        }
        .task(id: services.session.isMember) { await load() }
        .rcSheet(isPresented: $showsStory, title: model?.lesson.map { "\($0.title): the story" }) {
            if let lesson = model?.lesson { story(lesson) }
        }
        .onChange(of: phase) { if phase == .background { model?.leave() } }
        .onChange(of: model?.wasUpdated) {
            guard model?.wasUpdated == true else { return }
            toasts?.show("This lesson was updated. Reloading…")
            Task { await model?.reloadAfterUpdate() }
        }
        .onDisappear { model?.stop() }
    }

    private var title: String {
        guard let lesson = model?.lesson, let player = model?.player else { return "Lesson" }
        return LessonWords.bar(lesson, player.challenge)
    }

    private func load() async {
        let model = model ?? LessonModel(slug: slug, source: from, services: services)
        self.model = model
        await model.load()
    }

    @ViewBuilder private func failure(_ error: APIError) -> some View {
        if let reason = error.paywallReason {
            RCEmptyState(
                "Lessons Are for Members", message: "The coach narrates the game, and you find the legend’s moves on the board.",
                art: .entryLesson, primary: .init("See Membership") { navigator.showPaywall(reason) },
                link: .init("Browse Legends") { navigator.openLegends(services) })
        } else if error.code == .notFound {
            RCEmptyState(
                "We Couldn’t Find That Lesson", message: "It may have moved. The legends and their positions are still there.",
                art: .error404, primary: .init("Browse Legends") { navigator.openLegends(services) })
        } else {
            LoadFailure(title: "The Lesson Didn’t Load", message: "Something went wrong on our side. Try again in a moment.")
                .view(error) { await model?.load() }
        }
    }

    private func openStory() {
        services.analytics.capture("learn_lesson_story_toggled", ["lesson": .string(slug)])
        if model?.player?.isPlaying == true { model?.togglePlay() }
        showsStory = true
    }

    private func story(_ lesson: LessonPayload) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            LearnOverline("\(lesson.whiteName) vs \(lesson.blackName)")
            Text(verbatim: lesson.story.curly).rcTextStyle(Self.storyStyle).foregroundStyle(RCColor.text)
                .accessibilityIdentifier("lesson-story-text")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, RCSpacing.s16)
    }

    private static let storyStyle = RCTextStyle(font: "InstrumentSerif-Italic", size: 20, lineHeight: 1.35, relativeTo: .body)

    private func finish() async {
        guard await model?.end() != nil else { return }
        navigator.replace(.lessonComplete(slug: slug))
    }
}

struct LessonSkeleton: View {
    @Environment(\.learnWidth) private var width
    var body: some View {
        RCSkeletonGroup {
            RCSkeleton(width: 160, height: 12).padding(RCSpacing.s12)
            RCSkeleton(height: max(RCSize.minBoard, min(width, 480)))
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                RCSkeleton(width: 120, height: 12)
                RCSkeleton(height: 60)
            }
            .padding(RCSpacing.screenMargin)
        }
    }
}

/// The board, the coach and the transport bar.
private struct LessonStage: View {
    let model: LessonModel
    let lesson: LessonPayload
    let player: LessonPlayer
    let finish: @MainActor () async -> Void
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var size = CGSize.zero

    private struct Clock: Hashable {
        let run: String
        let isPlaying, isActive: Bool
        let speed: LessonPlayer.Speed
    }

    private var isWide: Bool { size.width >= 700 && !textSize.isAccessibilitySize }

    /// The text needs its place under the board on a short phone too.
    private var board: CGFloat {
        if isWide { return max(RCSize.minBoard, min(RCSize.maxBoardPlay, size.width * 0.58, size.height - 80)) }
        return max(RCSize.minBoard, min(size.width, size.height - 280))
    }

    var body: some View {
        Group {
            if size == .zero {
                Color.clear
            } else if isWide {
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        meta
                        boardView
                    }
                    .frame(width: board)
                    .padding(.horizontal, RCSpacing.s24)
                    .frame(maxHeight: .infinity, alignment: .top)
                    VStack(spacing: 0) {
                        ScrollView { panel.padding(RCSpacing.s24) }
                        transport
                    }
                    .background(RCColor.surface, ignoresSafeAreaEdges: .bottom)
                    .overlay(alignment: .leading) { RCRule(axis: .vertical) }
                }
            } else {
                VStack(spacing: 0) {
                    if textSize.isAccessibilitySize {
                        ScrollView {
                            VStack(spacing: 0) {
                                meta
                                boardView
                                panel.padding(RCSpacing.screenMargin)
                            }
                        }
                    } else {
                        meta
                        boardView
                        ScrollView { panel.padding(.horizontal, RCSpacing.screenMargin).padding(.vertical, RCSpacing.s12) }
                            .scrollBounceBehavior(.basedOnSize)
                            .background(RCColor.surface, ignoresSafeAreaEdges: [])
                            .overlay(alignment: .top) { RCRule() }
                    }
                    transport
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .task(id: Clock(run: player.runId, isPlaying: player.isPlaying, isActive: isActive, speed: player.speed)) { await run() }
        // What happened is sent at the latest half a minute after the last action.
        .task(id: player.events.count) {
            try? await Task.sleep(for: .seconds(30))
            if !Task.isCancelled { model.keep() }
        }
        .onChange(of: player.text) {
            if player.announcesText, !player.text.isEmpty { AccessibilityNotification.Announcement(player.text).post() }
        }
    }

    private func run() async {
        guard isActive else { return }
        while let wait = model.wait() {
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled else { return }
            model.tick()
        }
    }

    // MARK: Parts

    private var meta: some View {
        RCActionLine(alignment: .firstTextBaseline, rowSpacing: RCSpacing.s4) {
            Text(verbatim: LessonWords.game(lesson)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        } actions: {
            Text(verbatim: "\(LessonScore.label(player.stars)) so far").rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                .accessibilityIdentifier("lesson-stars")
        }
        .padding(.horizontal, isWide ? 0 : RCSpacing.screenMargin)
        .frame(minHeight: 36)
    }

    private var boardView: some View {
        var shown = BoardModel(player.board, orientation: lesson.orient)
        if let badge = player.badge { shown.badges[badge.square] = .grade(badge.badge.grade) }
        return RCBoardView(shown, look: .lesson, label: player.boardLabel) { event in
            if case .move(let move) = event { model.play(move.uci) }
        }
        .frame(width: board, height: board)
        .frame(maxWidth: .infinity)
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
            if !player.challenge.parts.isEmpty { challenge }
            HStack(alignment: .top, spacing: RCSpacing.s12) {
                RCAvatarView(lesson.legend.name, size: RCSize.avatarS, look: .ink).accessibilityHidden(true)
                Text(verbatim: player.text.isEmpty ? " " : player.text.curly)
                    .rcTextStyle(RCType.body)
                    .foregroundStyle(isWrong ? RCColor.bad : RCColor.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, RCSpacing.s4)
                    .id(player.text)
                    .transition(.opacity)
                    .accessibilityIdentifier("lesson-text")
            }
            .animation(RCMotion.coachSentence.animation(reduceMotion: reduceMotion), value: player.text)
            if player.isGuessing { guessing }
            if player.phase == .done {
                Text(verbatim: player.starsLine).rcTextStyle(RCType.button).foregroundStyle(RCColor.good)
                    .accessibilityIdentifier("lesson-finished")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var isWrong: Bool { if case .wrong = player.phase { true } else { false } }

    private var challenge: some View {
        let challenge = player.challenge
        // Beside the bars very large text would break inside a word.
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        return layout {
            Text(verbatim: challenge.label).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
            HStack(spacing: RCSpacing.s4) {
                ForEach(Array(challenge.parts.enumerated()), id: \.offset) { _, part in
                    color(part).frame(width: 22, height: 3)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(challenge.spokenLabel)
    }

    private func color(_ part: LessonPlayer.Challenge.Part) -> Color {
        switch part {
        case .done: RCColor.accent
        case .current: RCColor.accent.opacity(0.5)
        case .open: RCColor.borderStrong
        }
    }

    @ViewBuilder private var guessing: some View {
        RCButtonRow(main: 1) {
            RCButton("Hint", icon: .hint, kind: .secondary, fills: true) { model.showHint() }
                .disabled(!player.canHint)
                .accessibilityIdentifier("lesson-hint")
            RCButton(player.showMoveLabel.curly, kind: .secondary, fills: true) { model.showMove() }
                .accessibilityIdentifier("lesson-show")
        }
        if voiceOver { RCMoveField(fen: player.fen) { model.play($0.uci) } }
    }

    // MARK: Transport

    private var transport: some View {
        Group {
            if player.phase == .done {
                RCButton("Finish Lesson", size: .large, fills: true, isLoading: model.isFinishing) { Task { await finish() } }
                    .accessibilityIdentifier("lesson-finish")
            } else {
                HStack(spacing: RCSpacing.s6) {
                    RCIconButton(.stepBack, label: "Previous Move", size: .large) { model.previous() }
                        .disabled(!player.canGoBack)
                        .keyboardShortcut(.leftArrow, modifiers: [])
                    RCIconButton(player.isPlaying ? .pauseMoves : .playMoves, label: playLabel, size: .large, isOn: !player.isPlaying) {
                        model.togglePlay()
                    }
                    .disabled(player.isGuessing)
                    .keyboardShortcut(.space, modifiers: [])
                    .accessibilityIdentifier("lesson-play")
                    RCProgressBar(player.fractionPlayed, label: "Lesson").padding(.horizontal, RCSpacing.s8)
                    RCIconButton(.stepForward, label: "Next Move", size: .large) { model.next() }
                        .disabled(!player.canGoForward)
                        .keyboardShortcut(.rightArrow, modifiers: [])
                        .accessibilityIdentifier("lesson-next")
                    RCButton(player.speed.label, kind: .secondary, size: .large) { model.changeSpeed() }
                        .accessibilityLabel("Narration speed \(player.speed.label)")
                }
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.reviewBar)
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule() }
        .toastsStayAbove()
    }

    private var playLabel: String { player.isGuessing ? "Find the move on the board" : player.primaryLabel }
}

extension LessonBadge {
    var grade: RCMoveGrade {
        switch self {
        case .best: .best
        case .brilliant: .brilliant
        case .greatFind: .great
        }
    }
}
