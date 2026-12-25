import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// RV9 and RV10: questions about one game, or in general.
struct CoachScreen: View {
    private let services: AppServices
    @State private var model: CoachModel
    @State private var voice = CoachVoice()
    /// The conversation has the whole height, the board is away.
    @State private var isExpanded = false
    @State private var showsConsent = false
    @State private var showsLine = false
    @State private var reported: ReportTarget?
    @State private var afterSheet: (@MainActor () -> Void)?
    @State private var isAtEnd = true
    /// The end of the conversation was on screen, which is where it opens.
    @State private var hasOpened = false
    @State private var seesOldest = false
    /// A message stands above the field, not on it.
    @State private var footerHeight: CGFloat = 0
    @FocusState private var isTyping: Bool
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    private struct ReportTarget: Identifiable { let id: String }

    init(_ link: CoachLink, services: AppServices) {
        self.services = services
        _model = State(initialValue: CoachModel(link, services: services))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { leave() }, title: "Ask the coach") {}
            content
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .rcSheet(isPresented: $showsConsent, title: "Before You Ask the Coach", onClosed: consentClosed) {
            CoachConsent {
                model.allow()
                showsConsent = false
            } onDecline: {
                model.decline()
                showsConsent = false
            } onPrivacy: {
                afterSheet = { navigator.push(.legal(.privacy)) }
                showsConsent = false
            }
        }
        .rcSheet(item: $reported, title: "Report This Answer") { target in
            ReportAnswerSheet(ref: target.id, api: services.api) {
                reported = nil
                toasts?.show("Thanks. We read every report.", kind: .success)
            }
        }
        .task(id: isActive) {
            guard isActive else { return }
            await model.load()
            showsConsent = model.phase == .needsPermission
            for await event in services.realtime.events(["analysis:done", "analysis:failed", "entitlement:changed", RealtimeEvent.resync]) {
                await model.take(event)
            }
        }
        .onChange(of: model.phase) { if model.phase == .needsPermission, isActive { showsConsent = true } }
        .onChange(of: scenePhase) { if scenePhase == .active, isActive { Task { await model.resumed() } } }
        .onChange(of: isActive) { if !isActive { voice.stop() } }
        .onDisappear { voice.stop() }
        .onChange(of: model.notice) { announce() }
        .onChange(of: model.active) { before, now in
            guard before != nil, now == nil, let answer = model.turns.last(where: { $0.id == before })?.answer else { return }
            let text = if case .fallback(let fallback) = answer.state { fallback.text } else { answer.sentences.isEmpty ? CoachAnswer.couldNotAnswer : answer.text }
            AccessibilityNotification.Announcement(text).post()
        }
    }

    private func leave() {
        model.leave()
        navigator.pop()
    }

    private func consentClosed() {
        if let action = afterSheet {
            afterSheet = nil
            return action()
        }
        if model.phase == .needsPermission { return leave() }
        Task { await model.load() }
    }

    private func announce() {
        switch model.notice {
        case .illegalMove: AccessibilityNotification.Announcement(CoachText.illegal).post()
        case .inFlight: AccessibilityNotification.Announcement(CoachText.inFlight).post()
        case .burst, .gone, nil: break
        }
        guard model.notice == .illegalMove else { return }
        Task {
            try? await Task.sleep(for: .seconds(2.5))
            if model.notice == .illegalMove { model.notice = nil }
        }
    }

    // MARK: States

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: CoachSkeleton()
        case .needsPermission: Color.clear
        case .ready, .notReady: stage
        case .noGames:
            page {
                RCEmptyState(
                    "The Coach Needs a Game to Look At", message: "Play a game or import yours, and the coach will go through it with you.", art: .coach,
                    primary: .init("Play a Game", icon: .tabPlay) { navigator.switchTab(.play) },
                    link: services.session.flag("import-v3") ? .init("Import Games") { navigator.push(.settings(.connected)) } : nil)
            }
        case .missing:
            page {
                RCEmptyState(
                    "We Couldn’t Find That Game", message: "The link may be wrong, or this game isn’t one of yours.", art: .error404,
                    primary: .init("Back to My Games") { navigator.switchTab(.review) })
            }
        case .locked(let reason): 
            if model.context == nil {
                page {
                    VStack(alignment: .leading, spacing: RCSpacing.s16) {
                        picture
                        members(reason)
                    }
                    .padding(RCSpacing.sheetPadding)
                        .background(RCColor.surface, ignoresSafeAreaEdges: [])
                        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
                        .frame(maxWidth: RCSize.readableMaxWidth)
                        .padding(RCSpacing.screenMargin)
                }
            } else {
                stage
            }
        case .failed(let error):
            page {
                RCErrorState(
                    "The Coach Couldn’t Load", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                    art: error.isConnectivity ? .offline : .error500
                ) { await model.load() }
            }
        }
    }

    private func page(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView { content().frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private var stage: some View {
        GeometryReader { proxy in
            let isWide = proxy.size.width >= 700 && proxy.size.width > proxy.size.height
            if isWide {
                HStack(spacing: 0) {
                    board.frame(maxWidth: RCSize.maxBoardReview).aspectRatio(1, contentMode: .fit).padding(RCSpacing.s16)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    RCRule(axis: .vertical)
                    conversation(canExpand: false).frame(width: 440)
                }
            } else {
                let size = Self.board(proxy.size)
                VStack(spacing: 0) {
                    if !isExpanded, size > 0 {
                        board.frame(width: size, height: size).padding(.bottom, RCSpacing.s12)
                    }
                    conversation(canExpand: size > 0)
                }
                // Large words need the room more than the board does; the button brings it back.
                .onAppear { if typeSize.isAccessibilitySize { isExpanded = true } }
            }
        }
    }

    /// The board is small: the words matter here. With the keyboard open there may be no room for it.
    static func board(_ size: CGSize) -> CGFloat {
        let wanted = max(184, min(0.34 * size.height, size.width - RCSpacing.screenMargin * 2, 420))
        let room = size.height - conversationMin
        return room < 120 ? 0 : min(wanted, room)
    }

    private static let conversationMin: CGFloat = 264

    @ViewBuilder private var board: some View {
        if let board = model.board {
            RCBoardView(board, look: .lesson, label: model.boardLabel) { event in
                switch event {
                case .move(let move): model.play(move)
                case .illegal: model.notice = .illegalMove
                default: break
                }
            }
        } else {
            RCBoardPicture(BoardModel(fen: "8/8/8/8/8/8/8/8 w - - 0 1"), look: .lesson, label: "The board appears when the review is ready")
        }
    }

    // MARK: Conversation

    private func conversation(canExpand: Bool) -> some View {
        VStack(spacing: 0) {
            header(canExpand: canExpand)
            ScrollViewReader { scroll in
                ScrollView {
                    // Not a lazy stack: with large words it opened on an empty page, because it only guesses its height.
                    VStack(alignment: .leading, spacing: RCSpacing.s20) {
                        if model.hasOlder { older(scroll) }
                        if model.turns.isEmpty { intro } else { log }
                        explainCard
                        if model.phase == .notReady { notReady }
                        Color.clear.frame(height: 1).id(Self.end)
                            .onGeometryChange(for: Bool.self) { proxy in
                                (proxy.bounds(of: .scrollView)?.maxY ?? 0) > -RCSize.touchTarget
                            } action: { isVisible in
                                isAtEnd = isVisible
                                if isVisible { hasOpened = true }
                            }
                    }
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s12)
                    .readable()
                }
                .defaultScrollAnchor(model.turns.isEmpty ? .top : .bottom)
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: model.turns.count) { before, now in
                    if now > before, model.active != nil { toEnd(scroll) }
                }
                .onChange(of: model.turns.last?.answer) { if isAtEnd { toEnd(scroll) } }
                .overlay(alignment: .bottom) {
                    if !isAtEnd, model.active != nil, model.turns.last?.answer?.sentences.isEmpty == false {
                        RCButton("New Answer", icon: .newAnswer, kind: .secondary, size: .small) { toEnd(scroll) }.padding(.bottom, RCSpacing.s8)
                    }
                }
            }
            footer
        }
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule() }
    }

    private static let end = "end"

    private func toEnd(_ scroll: ScrollViewProxy) {
        withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { scroll.scrollTo(Self.end, anchor: .bottom) }
    }

    private func header(canExpand: Bool) -> some View {
        HStack(spacing: RCSpacing.s8) {
            RCMoveOverline(about).foregroundStyle(RCColor.textSoft).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if canExpand || isExpanded {
                RCIconButton(.disclosure, label: isExpanded ? "Show Board" : "Expand Conversation", kind: .ghost) {
                    withAnimation(RCMotion.disclosure.animation(reduceMotion: reduceMotion)) { isExpanded.toggle() }
                }
                .rotationEffect(.degrees(isExpanded ? 0 : 180))
                .padding(.trailing, -RCIconButton.reach)
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .frame(minHeight: RCSize.touchTarget)
        .readable()
        .overlay(alignment: .bottom) { RCRule(RCColor.borderSubtle) }
    }

    /// "After 18…Bg3 · vs tal_fan_77"
    private var about: String {
        guard let game = model.context?.game else { return "About your recent games" }
        guard let label = model.view?.position.label.components(separatedBy: " · ").first else { return "Your game vs \(game.opponentName)" }
        return "\(label) · vs \(game.opponentName)"
    }

    private func older(_ scroll: ScrollViewProxy) -> some View {
        RCSpinner().foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, minHeight: RCSize.touchTarget)
            .accessibilityLabel("Loading older questions")
            .onGeometryChange(for: Bool.self) { proxy in
                (proxy.bounds(of: .scrollView)?.minY ?? 0) < proxy.size.height
            } action: { seesOldest = $0 }
            .task(id: hasOpened && seesOldest) {
                // The conversation opens at its end; what is older is loaded when somebody goes there.
                guard hasOpened, seesOldest else { return }
                let first = model.turns.first?.id
                await model.loadOlder()
                // The person keeps their place.
                if let first { scroll.scrollTo(first, anchor: .top) }
            }
    }

    private var picture: some View {
        RCArt.coach.image.resizable().scaledToFit().frame(width: 72, height: 72).accessibilityHidden(true)
    }

    @ViewBuilder private var intro: some View {
        if let starter = model.view?.starter, !starter.sentences.isEmpty {
            HStack(alignment: .top, spacing: RCSpacing.sheetGap) {
                RCCoachMark()
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    ForEach(Array(starter.sentences.enumerated()), id: \.offset) { index, sentence in
                        RCMoveProse(sentence).foregroundStyle(index == 0 ? RCColor.text : RCColor.textSoft)
                    }
                }
                .padding(.top, RCSpacing.s2)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
        } else if model.phase != .notReady {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                picture
                Text(model.isGeneral ? "What would you like to know about your games?" : "What would you like to know about this position?")
                    .rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: (model.canAskWhatIf ? "Ask in your own words, pick a question below, or play a move on the board to ask “what if”. " : "Ask in your own words, or pick a question below. ") + CoachText.checked)
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
        }
        if showsQuestionRows, let suggestions = model.view?.suggestions {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text("Suggested questions").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
                VStack(spacing: 0) {
                    ForEach(suggestions) { suggestion in
                        RCRule(RCColor.borderSubtle)
                        Button { ask(suggestion) } label: {
                            HStack(spacing: RCSpacing.s12) {
                                RCMoveProse(suggestion.label).foregroundStyle(RCColor.text).multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                RCRowArrow()
                            }
                            .frame(minHeight: RCSize.buttonLarge)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(!model.canAsk)
                    }
                }
            }
        }
    }

    /// In a new conversation about a game the questions are rows; later they are chips above the field.
    private var showsQuestionRows: Bool { model.turns.isEmpty && !model.isGeneral && model.phase == .ready && model.explain == nil }

    private var log: some View {
        ForEach(model.turns) { turn in CoachTurnView(turn: turn, actions: actions(turn)).id(turn.id) }
    }

    private func actions(_ turn: CoachTurn) -> CoachTurnView.Actions {
        guard let answer = turn.answer else { return .init() }
        var actions = CoachTurnView.Actions()
        if model.isElsewhere(answer) {
            actions.drawing = ("Go to This Position", .forward, { Task { await model.open(answer, in: turn.id) } })
        } else if model.drawing(of: answer) != nil {
            let isShown = model.shown == turn.id
            actions.drawing = (isShown ? "Hide Arrows" : "Show on Board", isShown ? .remove : .engineLineOnly, {
                model.toggleDrawing(turn.id)
                if model.shown == turn.id { isExpanded = false }
            })
        }
        if services.session.flag("coach-voice"), services.prefs.value.sound.coachVoice {
            actions.listen = (voice.speaking == turn.id, { voice.toggle(turn.id, answer.text, rate: services.prefs.value.sound.voiceRate) })
        }
        actions.copy = {
            #if os(iOS)
            UIPasteboard.general.string = answer.text
            #endif
            toasts?.show("Copied", kind: .success)
        }
        actions.report = { if let ref = answer.ref { reported = ReportTarget(id: ref) } }
        if answer.canRetry, model.canAsk { actions.retry = { model.retry(turn.id) } }
        return actions
    }

    @ViewBuilder private var explainCard: some View {
        if let explain = model.explain, model.phase == .ready {
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text("Explain this move").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    (Text(verbatim: explain.san).font(RCType.move.font) + Text(verbatim: " · \(explain.label) · from your review"))
                        .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                    Text("The coach will explain why this move was marked, using the engine’s line.")
                        .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButton("Explain \(explain.san)", icon: .askCoach) { model.askExplanation() }.disabled(!model.canAsk)
                }
            }
        }
    }

    private var notReady: some View {
        let analysis = model.context?.analysis
        let hasFailed = analysis?.status == .failed || analysis?.status == .skipped
        return VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(
                hasFailed ? "The review couldn’t finish, so the coach has nothing to check against yet." : "The coach can answer once the review is ready."
            )
            .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            if !hasFailed, let analysis, analysis.totalPlies > 0 {
                let share = Double(analysis.gradedPlies) / Double(analysis.totalPlies)
                RCProgressBar(share, label: "Analysis")
                Text(verbatim: "Analysing · \(Int(share * 100))%").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            if let ref = model.link.gameRef {
                RCButton("Open the Review", kind: .secondary) {
                    model.leave()
                    navigator.replace(.review(ReviewLink(ref: ref)))
                }
            }
        }
    }

    // MARK: Footer

    @ViewBuilder private var footer: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if case .locked(let reason) = model.phase {
                members(reason)
            } else if model.phase == .ready {
                notice
                if !model.isPaused {
                    if !showsQuestionRows, model.draft.isEmpty, let suggestions = model.view?.suggestions, !suggestions.isEmpty { chips(suggestions) }
                    composer
                }
                engineLine
                labels
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .readable()
        .overlay(alignment: .top) { RCRule(RCColor.borderSubtle) }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footerHeight = $0 }
        .rcToastInset(footerHeight)
    }

    @ViewBuilder private var notice: some View {
        if model.isPaused, let quota = model.quota {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: CoachText.limit(quota)).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                RCButton("About Fair Use", kind: .text) { navigator.push(.help) }
            }
            .task(id: quota.resetsAt) { await wait(until: quota.resetsAt) }
        }
        switch model.notice {
        case .illegalMove: note(CoachText.illegal)
        case .inFlight: note(CoachText.inFlight)
        case .gone: note(CoachText.gone)
        case .burst(let until):
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                note(CoachText.burst(Int(until.timeIntervalSince(services.clock.now).rounded(.up))))
            }
            .task(id: until) { await wait(until: until) }
        case nil: EmptyView()
        }
    }

    private func wait(until date: Date) async {
        try? await Task.sleep(for: .seconds(max(0, date.timeIntervalSince(services.clock.now)) + 0.5))
        if !Task.isCancelled { await model.unlock() }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
    }

    private func chips(_ suggestions: [CoachSuggestion]) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: RCSpacing.s8) { ForEach(suggestions) { suggestion in RCChip(suggestion.label, isOn: false) { ask(suggestion) } } }
                .padding(.horizontal, RCSpacing.screenMargin)
        }
        .scrollIndicators(.hidden)
        .padding(.horizontal, -RCSpacing.screenMargin)
        .disabled(!model.canAsk)
    }

    private func ask(_ suggestion: CoachSuggestion) {
        isTyping = false
        model.ask(suggestion)
    }

    private var composer: some View {
        VStack(alignment: .trailing, spacing: RCSpacing.s4) {
            HStack(alignment: .bottom, spacing: RCSpacing.s8) {
                RCTextArea(typeSize.isAccessibilitySize ? "Ask" : model.isGeneral ? "Ask about your games" : "Ask about this position", text: $model.draft)
                    .focused($isTyping)
                    .accessibilityIdentifier("coach-question")
                if model.active != nil {
                    RCIconButton(.stop, label: "Stop Answer", size: .large, isLoading: model.isStopping) { model.stop() }
                        .accessibilityIdentifier("coach-stop")
                } else {
                    RCIconButton(.forward, label: "Send Question", kind: model.canSend ? .solid : .outline, size: .large) {
                        isTyping = false
                        model.send()
                    }
                    .disabled(!model.canSend)
                    .accessibilityIdentifier("coach-send")
                }
            }
            if model.question.count > model.maxQuestion - 50 {
                Text(verbatim: "\(model.question.count) / \(model.maxQuestion)").rcTextStyle(RCType.tag)
                    .foregroundStyle(model.question.count > model.maxQuestion ? RCColor.bad : RCColor.textSoft)
            }
        }
    }

    @ViewBuilder private var engineLine: some View {
        if showsLine, let line = model.view?.engineLine {
            (Text("Engine line: ") + Text(verbatim: CoachText.line(line)).font(RCType.moveReview.font))
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
        }
    }

    private var labels: some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s4)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s8))
        return layout {
            Group {
                if model.isPaused, let quota = model.quota {
                    TimelineView(.periodic(from: .now, by: 60)) { _ in Text(verbatim: CoachText.pause(quota, now: services.clock.now)) }
                } else {
                    Text(verbatim: model.quota?.label ?? "")
                }
            }
            .rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
            .frame(maxWidth: .infinity, alignment: .leading)
            if model.whatIf != nil, model.active == nil {
                RCButton("Back to Position", kind: .text) { model.backToPosition() }
            } else if model.view?.engineLine != nil {
                RCButton(showsLine ? "Hide Engine Line" : "Engine Line", kind: .text) { showsLine.toggle() }
            }
        }
    }

    private func members(_ reason: PaywallReason) -> some View {
        let text = CoachText.members(reason)
        return VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: text.title).rcTextStyle(RCType.paywallHead).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: text.message).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
            RCButton(text.button, size: .large, fills: true) { navigator.showPaywall(reason) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("members-only")
    }
}

extension View {
    /// On a tablet a line of the conversation stays short enough to read.
    fileprivate func readable() -> some View { frame(maxWidth: 640).frame(maxWidth: .infinity) }
}

private struct CoachSkeleton: View {
    var body: some View {
        GeometryReader { proxy in
            let size = CoachScreen.board(proxy.size)
            RCSkeletonGroup {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    RCSkeleton(height: size).frame(width: size).frame(maxWidth: .infinity)
                    RCSkeleton(width: 180, height: 10)
                    RCSkeleton(height: 12)
                    RCSkeleton(height: 12)
                    RCSkeleton(width: 220, height: 12)
                    Spacer()
                }
                .padding(.horizontal, RCSpacing.screenMargin)
            }
        }
        .accessibilityLabel("Loading the coach…")
    }
}
