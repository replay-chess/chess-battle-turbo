import RCBoard
import RCChess
import RCData
import RCDesign
import Observation
import SwiftUI

/// RV11: play on from a position against the engine on this device. Untimed, with as many take-backs as one likes.
@MainActor @Observable
final class PracticeModel {
    enum Phase: Equatable {
        case loading
        case ready
        case missing
        case illegal
        case locked(PaywallReason)
        case failed(APIError)
    }

    private(set) var phase = Phase.loading
    private(set) var context: PracticeContext?
    private(set) var session: PracticeSession?
    var isFlipped = false

    private let start: PracticeStart
    private let services: AppServices

    init(_ start: PracticeStart, services: AppServices) {
        self.start = start
        self.services = services
    }

    /// The game the position is from.
    var gameRef: String? { if case .game(let ref, _) = start { ref } else { nil } }

    var orientation: Side {
        let human = session?.game.human ?? .white
        return isFlipped ? human.opposite : human
    }

    func load() async {
        guard session == nil else { return }
        do {
            let context = try await services.api.value(.practice(start))
            guard var game = PracticeGame(startFEN: context.fen, human: context.humanColor) else { return phase = .illegal }
            if let saved = savedGame(context.fen) { game.restore(saved) }
            let session = PracticeSession(
                game, source: PracticeSession.Source(rawValue: context.source.rawValue) ?? .position, elo: context.botElo, engine: services.engine,
                coachWords: coachWords)
            session.onMove = { [weak self] move in self?.moved(move) }
            self.context = context
            self.session = session
            phase = .ready
        } catch {
            if error.code == .cancelled { return }
            if let reason = error.paywallReason { return phase = .locked(reason) }
            switch error.code {
            case .notFound, .forbidden, .conflict: phase = .missing
            case .illegalPosition, .validationFailed: phase = .illegal
            default: phase = .failed(error)
            }
        }
    }

    /// The coach's words for a hint. Nothing goes to the coach before the person allowed it.
    private var coachWords: PracticeSession.CoachWords? {
        guard services.session.flag("coach"), services.session.isMember, services.prefs.value.ai.isAllowed else { return nil }
        return { [api = services.api] fen, level, best in try? await api.value(.coachHint(fen: fen, level: level, best: best, pv: [])).text }
    }

    private func moved(_ move: Move) {
        guard let session else { return }
        let isMate = session.game.end?.method == .checkmate
        let isMine = move.side == session.game.human
        services.sounds.play(isMate || session.game.chess.isCheck ? .check : move.isCapture ? .capture : .move, gain: isMine ? 1 : 0.7)
        services.haptics.play(session.game.chess.isCheck ? .check : move.isCapture ? .capture : .moveLanded)
        save()
    }

    func takeBack() {
        session?.takeBack()
        save()
    }

    func reset() {
        session?.reset()
        save()
    }

    // MARK: Going on later

    private static func file(_ fen: String) -> String { "practice-" + String(fen.map { $0.isLetter || $0.isNumber ? $0 : "-" }) }

    private func savedGame(_ fen: String) -> PracticeGame.Saved? {
        services.session.me.flatMap { services.files.read(PracticeGame.Saved.self, Self.file(fen), of: $0.user.ref) }
    }

    private func save() {
        guard let ref = services.session.me?.user.ref, let game = session?.game else { return }
        let file = Self.file(game.startFEN)
        if let saved = game.saved { try? services.files.write(saved, file, of: ref) } else { services.files.remove(file, of: ref) }
    }
}

struct PracticeScreen: View {
    private let services: AppServices
    @State private var model: PracticeModel
    @State private var isExpanded = false
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase

    init(_ start: PracticeStart, services: AppServices) {
        self.services = services
        _model = State(initialValue: PracticeModel(start, services: services))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { navigator.pop() }, title: "Practice") {
                if model.phase == .ready { RCIconButton(.flipBoard, label: "Flip Board", kind: .ghost) { model.isFlipped.toggle() } }
            }
            switch model.phase {
            case .loading: skeleton
            case .ready: if let session = model.session, let context = model.context { stage(session, context) }
            case .missing:
                page(
                    RCEmptyState(
                        "We Couldn’t Find That Position", message: "Practice opens from one of your finished games or a legend position.", art: .error404,
                        primary: .init("Go to My Games") { navigator.switchTab(.review) }))
            case .illegal:
                page(
                    RCEmptyState(
                        "This Position Isn’t Legal",
                        message: "A practice position needs one king for each side, no pawns on the first or last rank, and the side that just moved must not be in check.",
                        art: .error404, primary: .init("Go Back") { navigator.pop() }))
            case .locked(let reason): page(MembersOnly(reason: reason).padding(RCSpacing.screenMargin))
            case .failed(let error):
                page(
                    RCErrorState(
                        "Couldn’t Load the Position", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                        art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() })
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.load() }
        // The engine rests while nobody looks at it.
        .task(id: isActive && scenePhase == .active && model.phase == .ready) {
            if isActive, scenePhase == .active { model.session?.start() } else { model.session?.stop() }
        }
        .onDisappear { model.session?.stop() }
    }

    private func page(_ content: some View) -> some View {
        ScrollView { content.frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private func stage(_ session: PracticeSession, _ context: PracticeContext) -> some View {
        GeometryReader { proxy in
            let isWide = StageMetrics(size: proxy.size, bars: 0).isWide
            let isCompact = proxy.size.height <= RCSize.compactStageHeight
            let bar = isCompact ? RCSize.playerBarCompact : RCSize.playerBar
            let metrics = StageMetrics(size: proxy.size, bars: bar * 2 + (isWide ? RCSpacing.s24 : RCSize.controlBar), isExpanded: isExpanded)
            let column = VStack(spacing: 0) {
                playerBar(session, model.orientation.opposite, .bottom, isCompact).stageColumn()
                board(session).frame(width: metrics.board, height: metrics.board).frame(maxWidth: .infinity)
                playerBar(session, model.orientation, .top, isCompact).stageColumn()
            }
            if isWide {
                HStack(alignment: .top, spacing: 0) {
                    column.frame(width: metrics.board).frame(maxWidth: .infinity).padding(.vertical, RCSpacing.s12)
                    RCRule(axis: .vertical)
                    VStack(spacing: 0) {
                        panel(session, context, metrics)
                        controls(session, context)
                    }
                    .frame(width: StageMetrics.panelMaxWidth)
                }
            } else {
                VStack(spacing: 0) {
                    column
                    panel(session, context, metrics)
                    controls(session, context)
                }
            }
        }
    }

    private func playerBar(_ session: PracticeSession, _ side: Side, _ edge: VerticalEdge, _ isCompact: Bool) -> some View {
        let isMine = side == session.game.human
        let me = services.session.me?.user
        let player =
            isMine
            ? RCPlayer(me?.name ?? "You", avatar: me?.avatarUrl.flatMap(URL.init(string:)), seed: me?.ref)
            : RCPlayer("Engine", rating: String(session.elo), look: .ink)
        return RCPlayerBar(
            player, isToMove: session.viewed == nil && session.game.end == nil && session.position.turn == side,
            boardEdge: edge, isCompact: isCompact
        ) {
            Text(verbatim: isMine ? session.memberStatus : session.engineStatus).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).lineLimit(1)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        }
    }

    private func board(_ session: PracticeSession) -> some View {
        let position = session.position
        var board = BoardModel(
            fen: position.fen, orientation: model.orientation, lastMove: position.lastMove.map { UCIMove(from: $0.from, to: $0.to) }, check: position.check)
        if session.acceptsMoves { board.input = .move(session.game.human, session.game.chess.boardTargets) }
        if session.viewed == nil, let arrow = session.hint?.arrow { board.arrows = [BoardArrow(arrow, paint: .color(RCColorValue(0x0369A1)))] }
        return RCBoardView(board, look: .live, label: session.boardLabel) { if case .move(let move) = $0 { session.play(move) } }
    }

    private func panel(_ session: PracticeSession, _ context: PracticeContext, _ metrics: StageMetrics) -> some View {
        StagePanel(isExpanded: $isExpanded, canExpand: metrics.canExpand, top: session.hint?.text) {
            // The answer to the button comes first: on a phone there is room for little more.
            if let hint = session.hint {
                ReviewNote(tone: .plain) { RCMoveProse(hint.text, style: RCType.buttonSecondary).foregroundStyle(RCColor.text) }
            }
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                if let from = context.fromLabel { Text(verbatim: from).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft) }
                Text(verbatim: context.title).rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: session.intro).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
            status(session)
            if let plan = context.planLine { CoachBlock(plan) }
            if !session.game.moves.isEmpty { moves(session) }
        }
    }

    @ViewBuilder private func status(_ session: PracticeSession) -> some View {
        if let end = session.game.endText, session.viewed == nil {
            ReviewNote(tone: session.game.end?.winner == session.game.human ? .good : .plain) {
                Text(verbatim: end).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
            }
        } else if let status = session.status {
            RCActionLine {
                HStack(spacing: RCSpacing.s8) {
                    if session.isThinking || !session.isEngineReady && !session.engineFailed {
                        RCSpinner()
                    } else if !session.engineFailed {
                        Circle().fill(RCColor.good).frame(width: 6, height: 6).accessibilityHidden(true)
                    }
                    Text(verbatim: status).rcTextStyle(RCType.uiStrong).foregroundStyle(session.engineFailed ? RCColor.bad : RCColor.text)
                }
            } actions: {
                if session.engineFailed { RCButton("Retry", kind: .secondary, size: .small) { session.retry() } }
                if session.viewed != nil { RCButton("Back to the Game", kind: .secondary, size: .small) { session.view(after: session.game.moves.count) } }
            }
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, RCSpacing.s4)
            .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget, alignment: .leading)
            .background(RCColor.bg, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
            .accessibilityElement(children: .contain)
            .onChange(of: status) { AccessibilityNotification.Announcement(status).post() }
        }
    }

    private func moves(_ session: PracticeSession) -> some View {
        let current = session.viewed ?? session.game.moves.count
        return RCFlow(spacing: RCSpacing.s4) {
            ForEach(Array(session.game.labels.enumerated()), id: \.offset) { index, label in
                RCChip(label, isOn: index + 1 == current, isMono: true) { session.view(after: index + 1) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Moves played")
    }

    private func controls(_ session: PracticeSession, _ context: PracticeContext) -> some View {
        var controls: [RCControl] = []
        if context.compareHref != nil, let ref = model.gameRef {
            controls.append(RCControl("Compare", icon: .compare) { navigator.push(.legendCompare(ref: ref)) })
        }
        controls += [
            RCControl("Take Back", icon: .takeBack, isDisabled: !session.game.canTakeBack || session.viewed != nil) { model.takeBack() },
            RCControl("Reset", icon: .reload, isDisabled: !session.canReset) { model.reset() },
            RCControl(session.hint?.level == 1 ? "Show Arrow" : "Hint", icon: .hint, isDisabled: !session.canHint) { session.showHint() },
        ]
        return RCControlBar(controls).stageFooter()
    }

    private var skeleton: some View {
        GeometryReader { proxy in
            let metrics = StageMetrics(size: proxy.size, bars: RCSize.playerBar * 2 + RCSize.controlBar)
            RCSkeletonGroup {
                VStack(alignment: .leading, spacing: 0) {
                    RCPlayerBarSkeleton()
                    RCSkeleton(height: metrics.board).frame(width: metrics.board).frame(maxWidth: .infinity)
                    RCPlayerBarSkeleton()
                    RCSkeleton(width: 220, height: 20).padding(RCSpacing.screenMargin)
                }
            }
        }
        .accessibilityLabel("Loading the position…")
    }
}
