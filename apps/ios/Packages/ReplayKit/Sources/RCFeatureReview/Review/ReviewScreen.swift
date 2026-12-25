import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// RV2, RV3 and RV4: a game with its grades, the analysis while it runs, and the key moments.
struct ReviewScreen: View {
    private let services: AppServices
    @State private var model: ReviewModel
    @State private var isExpanded = false
    @State private var sheet: Sheet?
    /// Runs when the sheet has left: only one thing at a time can be presented.
    @State private var afterSheet: (@MainActor () -> Void)?
    @State private var share: ShareItem?
    @State private var isSaving = false
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.rcReduceMotion) private var reduceMotion

    enum Sheet: Identifiable {
        case menu, moves, sharePosition(ply: Int)
        var id: String { String(describing: self) }
        var title: String {
            switch self {
            case .menu: "Review"
            case .moves: "Moves"
            case .sharePosition: "Share this position"
            }
        }
        var height: RCSheetHeight { if case .moves = self { .medium } else { .fit } }
    }

    init(_ link: ReviewLink, services: AppServices) {
        self.services = services
        _model = State(initialValue: ReviewModel(link, services: services))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: backLabel) { leave() }, title: title) {
                if model.canAskCoach, model.phase == .ready {
                    RCIconButton(.askCoach, label: model.walk == nil ? "Ask the Coach" : "Ask About This Move", kind: .ghost) {
                        navigator.push(.coach(model.coachLink))
                    }
                }
            }
            content
        }
        .rcSheet(item: $sheet, title: { $0.title }, onClosed: runAfterSheet) { sheet in sheetContent(sheet) }
        .shareSheet($share)
        .task { await model.appeared() }
        .task(id: isActive) {
            guard isActive else { return }
            let hold = services.realtime.hold(.review)
            defer { hold.release() }
            for await event in services.realtime.events(AnalysisEvent.names.union([RealtimeEvent.resync])) { model.take(event) }
        }
        .task(id: isActive && model.stage?.isWorking == true) {
            guard isActive else { return }
            await model.poll { services.realtime.status == .live }
        }
        .onChange(of: isActive) { if isActive { Task { await model.resumed() } } }
        .onChange(of: scenePhase) {
            if scenePhase == .active { Task { await model.resumed() } }
            if scenePhase == .background { model.walk?.flushSoon() }
        }
        .onDisappear { model.walk?.flushSoon() }
        .onChange(of: model.toast) { show(model.toast) { model.toast = nil } }
        .onChange(of: model.walk?.toast) { show(model.walk?.toast) { model.walk?.toast = nil } }
        .sensoryAnnouncement(announcement)
    }

    // MARK: Chrome

    private var title: String {
        guard let review = model.review else { return "Review" }
        return ReviewCopy.title(review.opponent.name)
    }

    private var backLabel: String {
        switch model.link.from {
        case .archive: "My Games"
        case .home: "Home"
        case .gameOver: "Game"
        case nil: "Back"
        }
    }

    private func leave() {
        model.walk?.flushSoon()
        navigator.pop()
    }

    private func show(_ toast: RCToast?, _ clear: () -> Void) {
        guard let toast else { return }
        toasts?.show(toast)
        clear()
    }

    /// What changed by itself, for VoiceOver.
    private var announcement: String? {
        switch model.stage {
        case .done: "Analysis ready"
        case .failed: "Couldn’t finish analysis"
        case .writing: "Finding your key moments"
        default: nil
        }
    }

    // MARK: States

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: ReviewSkeleton()
        case .ready: if let line = model.line { stage(line) }
        case .missing:
            page {
                RCEmptyState(
                    "We Couldn’t Find That Review", message: "The link may be wrong, or this game isn’t one of yours.", icon: .search, art: .error404,
                    primary: .init("Back to My Games") { navigator.switchTab(.review); navigator.popToRoot() })
            }
        case .locked(let reason):
            page { MembersOnly(reason: reason).padding(RCSpacing.screenMargin) }
        case .failed(let error):
            page {
                RCErrorState(
                    "Couldn’t Load This Review", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                    art: error.isConnectivity ? .offline : .error500
                ) { await model.load() }
            }
        }
    }

    private func page(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView { content().frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private func stage(_ line: GameLine) -> some View {
        GeometryReader { proxy in
            let isCompact = proxy.size.height <= RCSize.compactStageHeight
            let isWalking = model.walk != nil
            let bar = isCompact ? RCSize.playerBarCompact : RCSize.playerBar
            let isWide = StageMetrics(size: proxy.size, bars: 0).isWide
            let metrics = StageMetrics(
                size: proxy.size, bars: isWide ? bar * 2 + RCSpacing.s24 : bar + (isWalking ? 0 : RCSize.buttonLarge) + RCSize.reviewBar,
                isExpanded: isExpanded)
            if isWide {
                HStack(alignment: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        opponentBar(isCompact: isCompact)
                        board(line).frame(width: metrics.board, height: metrics.board)
                        ownBar(isCompact: isCompact)
                    }
                    .frame(width: metrics.board)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, RCSpacing.s12)
                    RCRule(axis: .vertical)
                    VStack(spacing: 0) {
                        if !isWalking { strip(line) }
                        panel(metrics)
                        footer
                    }
                    .frame(width: StageMetrics.panelMaxWidth)
                }
            } else {
                VStack(spacing: 0) {
                    opponentBar(isCompact: isCompact).stageColumn()
                    board(line).frame(width: metrics.board, height: metrics.board).frame(maxWidth: .infinity)
                    if !isWalking { strip(line) }
                    panel(metrics)
                    footer
                }
            }
        }
    }

    // MARK: Board

    private func opponentBar(isCompact: Bool) -> some View {
        playerBar(model.orientation.opposite, edge: .bottom, isCompact: isCompact) {
            RCEvalBar(
                whiteShare: model.evaluation?.whiteShare ?? 50, orientation: model.orientation,
                score: model.evaluation.map { scoreText($0, for: model.review?.you ?? .white) })
        }
    }

    private func ownBar(isCompact: Bool) -> some View {
        playerBar(model.orientation, edge: .top, isCompact: isCompact) { EmptyView() }
    }

    @ViewBuilder private func playerBar(_ side: Side, edge: VerticalEdge, isCompact: Bool, @ViewBuilder accessory: () -> some View) -> some View {
        if let player = model.review?.players[side] {
            RCPlayerBar(
                RCPlayer(player.name, rating: player.ratingLabel, look: player.isYou ? .ink : player.look), boardEdge: edge, isCompact: isCompact,
                accessory: accessory)
        }
    }

    @ViewBuilder private func board(_ line: GameLine) -> some View {
        if let walk = model.walk {
            RCBoardView(walk.run.board.model(orientation: model.orientation, played: walk.run.playedBadge), look: .lesson, label: "Review board. \(walk.run.caption)") {
                if case .move(let move) = $0 { walk.play(move) }
            }
            .task(id: walk.run.phase) {
                guard let wait = walk.run.wait else { return }
                try? await Task.sleep(for: wait)
                if !Task.isCancelled { walk.advance() }
            }
        } else {
            RCBoardView(
                line.model(after: model.ply, orientation: model.orientation, grades: model.grades), look: .lesson,
                label: "Game review board. \(line.positionLabel(after: model.ply))"
            )
            .gesture(
                DragGesture(minimumDistance: 24).onEnded { drag in
                    guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
                    model.step(drag.translation.width < 0 ? 1 : -1)
                })
        }
    }

    private func strip(_ line: GameLine) -> some View {
        RCMoveStrip(
            line.items(model.grades), current: model.ply < 0 ? nil : line.startPly + model.ply + 1, style: .review,
            onSelect: { model.show($0 - line.startPly - 1) }, onList: { sheet = .moves })
    }

    // MARK: Panel and footer

    private func panel(_ metrics: StageMetrics) -> some View {
        StagePanel(isExpanded: $isExpanded, canExpand: metrics.canExpand) {
            if let walk = model.walk {
                MomentPanel(walk: walk, canAsk: model.canAskCoach) { navigator.push(.coach(model.coachLink)) }
            } else {
                SummaryPanel(model: model, isWide: metrics.isWide, isCompact: metrics.isCompact)
            }
        }
    }

    private var footer: some View {
        Group {
            if let walk = model.walk { momentFooter(walk) } else { summaryFooter }
        }
        .stageFooter()
    }

    private var summaryFooter: some View {
        let last = (model.line?.moves.count ?? 0) - 1
        return RCReviewBar(
            leading: [RCControl("Previous Move", icon: .movePrevious, isDisabled: model.ply < 0) { model.step(-1) }],
            primary: primary,
            trailing: [
                RCControl("Next Move", icon: .moveNext, isDisabled: model.ply >= last) { model.step(1) },
                RCControl("More", icon: .more, spoken: "More options") { sheet = .menu },
            ])
    }

    private var primary: RCReviewBar.Primary {
        switch model.stage {
        case .queued, .running, .writing, nil:
            .init(model.progress.percent > 0 ? "Analysing… \(model.progress.percent)%" : "Analysing…", isDisabled: true) {}
        case .failed(let retryable, _):
            retryable
                ? .init("Retry Analysis", icon: .retry, isLoading: model.isRetrying) { model.retry() }
                : .init("Report a Problem") { navigator.push(.contact) }
        case .skipped: .init("Back to My Games") { backToGames() }
        case .notReviewed: .init("See Membership") { navigator.showPaywall(services.lockedReason ?? .expired) }
        case .done:
            model.moments.isEmpty
                ? .init("Done") { navigator.push(.reviewComplete(ref: model.ref)) }
                : .init(typeSize.isAccessibilitySize ? "Start Review" : ReviewCopy.startReview(model.moments.count)) { start() }
        }
    }

    /// Someone whose membership ended can still read; the walk writes, so it is for members.
    private func start() {
        if let reason = services.lockedReason { navigator.showPaywall(reason) } else { model.startReview() }
    }

    private func backToGames() {
        if model.link.from == .archive { navigator.pop() } else { navigator.push(.games()) }
    }

    private func momentFooter(_ walk: MomentWalk) -> some View {
        let isAnswered = !walk.run.isAsking || walk.isAnswered(walk.index)
        return RCReviewBar(
            leading: [
                RCControl("Previous Moment", icon: .movePrevious, spoken: walk.index == 0 ? "Back to the Summary" : nil) { model.previousMoment() }
            ],
            primary: walk.run.isAsking
                ? .init("Reveal the Answer") { walk.reveal() }
                : walk.isLast
                    ? .init("Finish Review", isLoading: walk.isFinishing) { finish(walk) } : .init("Next Moment") { walk.go(to: walk.index + 1) },
            trailing: [
                RCControl("Next Moment", icon: .moveNext, isDisabled: !isAnswered || walk.isLast) { walk.go(to: walk.index + 1) }
            ])
    }

    private func finish(_ walk: MomentWalk) {
        Task {
            await walk.finish()
            navigator.replace(.reviewComplete(ref: model.ref))
        }
    }

    // MARK: Sheets

    @ViewBuilder private func sheetContent(_ sheet: Sheet) -> some View {
        switch sheet {
        case .menu: menu
        case .moves:
            if let line = model.line {
                RCMoveList(line.items(model.grades), current: model.ply < 0 ? nil : line.startPly + model.ply + 1) { ply in
                    model.show(ply - line.startPly - 1)
                    self.sheet = nil
                }
            }
        case .sharePosition(let ply):
            if let line = model.line {
                SharePositionSheet(
                    ref: model.ref, ply: ply, fen: line.fens[ply + 1], orientation: model.orientation,
                    subtitle: "Move \(line.number(of: max(ply, 0))) · \(line.turn(after: ply))", services: services)
            }
        }
    }

    @ViewBuilder private var menu: some View {
        let isDone = model.stage == .done
        VStack(spacing: 0) {
            RCMenuRow("Flip Board", icon: .flipBoard) {
                model.isFlipped.toggle()
                sheet = nil
            }
            if services.session.flag("review-share"), model.canWrite {
                RCMenuRow("Share Analysis", icon: .shareReview) { go { navigator.push(.reviewShare(ref: model.ref)) } }.disabled(!isDone)
            }
            if services.session.flag("play-hub-v3"), model.canWrite {
                RCMenuRow("Share Position", icon: .share) {
                    let ply = model.walk.map { $0.run.moment.ply - 1 } ?? model.ply
                    go { sheet = .sharePosition(ply: ply) }
                }
                .disabled(!isDone)
            }
            if model.canAskCoach { RCMenuRow("Ask the Coach", icon: .askCoach) { go { navigator.push(.coach(model.coachLink)) } } }
            RCMenuRow("Download PGN", icon: .download) { go(savePGN) }.disabled(!isDone || isSaving)
            if let legend = model.review?.game.legend {
                RCMenuRow("Compare with \(legend.name)", icon: .compare) { go { navigator.push(.legendCompare(ref: model.ref)) } }
            }
            RCMenuRow("How We Grade Moves", icon: .info) { go { navigator.push(.howWeGrade) } }
            RCMenuRow("Back to the Game", icon: .back) { go { navigator.push(.game(ref: model.ref)) } }
        }
    }

    private func go(_ action: @escaping @MainActor () -> Void) {
        afterSheet = action
        sheet = nil
    }

    private func runAfterSheet() {
        let action = afterSheet
        afterSheet = nil
        action?()
    }

    private func savePGN() {
        guard let review = model.review else { return }
        isSaving = true
        Task {
            defer { isSaving = false }
            do {
                let data = try await model.pgn()
                share = ShareItem(file: try SharedFiles.write(data, named: ReviewCopy.pgnName(review), services: services))
            } catch {
                toasts?.show("Couldn’t download the PGN. Try again.", kind: .error)
            }
        }
    }
}

private struct ReviewSkeleton: View {
    var body: some View {
        GeometryReader { proxy in
            let metrics = StageMetrics(size: proxy.size, bars: RCSize.playerBar + RCSize.buttonLarge + RCSize.reviewBar)
            RCSkeletonGroup {
                VStack(alignment: .leading, spacing: 0) {
                    RCPlayerBarSkeleton()
                    RCSkeleton(height: metrics.board).frame(width: metrics.board).frame(maxWidth: .infinity)
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        RCSkeleton(width: 180, height: 12)
                        RCSkeleton(height: 12)
                        RCSkeleton(height: 12)
                        RCSkeleton(width: 220, height: 12)
                    }
                    .padding(RCSpacing.screenMargin)
                }
            }
        }
        .accessibilityLabel("Loading the review…")
    }
}

extension View {
    /// Tells VoiceOver what changed by itself on the screen.
    func sensoryAnnouncement(_ text: String?) -> some View {
        onChange(of: text) { before, now in
            if before != nil || now != nil, let now { AccessibilityNotification.Announcement(now).post() }
        }
    }
}
