import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// RV8: your game and the legend's, side by side.
struct CompareScreen: View {
    private let services: AppServices
    @State private var model: CompareModel
    @State private var isExpanded = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase

    init(ref: String, tab: LegendCompareTab?, ply: Int?, services: AppServices) {
        self.services = services
        _model = State(initialValue: CompareModel(ref: ref, tab: tab, ply: ply, services: services))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { navigator.pop() }, title: model.compare.map { "You and \($0.legend.name)" } ?? "Compare") {
                if let coach = model.coach { RCIconButton(.askCoach, label: "Ask the Coach", kind: .ghost) { navigator.push(.coach(coach)) } }
            }
            switch model.phase {
            case .loading: skeleton
            case .ready: if let compare = model.compare { stage(compare) }
            case .missing:
                page(
                    RCEmptyState(
                        "No Comparison for This Game", message: "A comparison needs a game that started from a legend’s position.", art: .legend,
                        primary: .init("Back to the Review") { navigator.pop() }))
            case .locked(let reason): page(MembersOnly(reason: reason).padding(RCSpacing.screenMargin))
            case .failed(let error):
                page(
                    RCErrorState(
                        "Couldn’t Load the Comparison", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                        art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() })
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.load() }
        .task(id: isActive) {
            guard isActive else { return }
            for await event in services.realtime.events(["compare:ready", "analysis:done", RealtimeEvent.resync]) { await model.take(event) }
        }
        .onChange(of: isActive) { if !isActive { model.narration?.pause() } }
        .onChange(of: scenePhase) { if scenePhase != .active { model.narration?.pause() } }
        .onDisappear { model.narration?.pause() }
    }

    private func page(_ content: some View) -> some View {
        ScrollView { content.frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private func stage(_ compare: LegendCompare) -> some View {
        GeometryReader { proxy in
            let isWide = StageMetrics(size: proxy.size, bars: 0).isWide
            let metrics = StageMetrics(
                size: proxy.size, bars: isWide ? RCSize.playerBar + RCSpacing.s24 : RCSize.playerBar + RCSize.touchTarget * 2 + RCSize.reviewBar,
                isExpanded: isExpanded)
            let column = VStack(spacing: 0) {
                opponent(compare).stageColumn()
                if let board = model.board {
                    RCBoardView(board, look: .lesson, label: model.boardLabel)
                        .frame(width: metrics.board, height: metrics.board)
                        .frame(maxWidth: .infinity)
                }
            }
            if isWide {
                HStack(alignment: .top, spacing: 0) {
                    column.frame(width: metrics.board).frame(maxWidth: .infinity).padding(.vertical, RCSpacing.s12)
                    RCRule(axis: .vertical)
                    VStack(spacing: 0) {
                        if !typeSize.isAccessibilitySize { stepper(compare) }
                        side(compare, metrics)
                    }
                    .frame(width: StageMetrics.panelMaxWidth)
                }
            } else {
                VStack(spacing: 0) {
                    column
                    // Large words scroll with the text: the line would not leave the board its room.
                    if !typeSize.isAccessibilitySize { stepper(compare) }
                    side(compare, metrics)
                }
            }
        }
    }

    @ViewBuilder private func side(_ compare: LegendCompare, _ metrics: StageMetrics) -> some View {
        RCTabs(LegendCompareTab.shown, selection: $model.tab) { CompareText.title($0, compare.legend.name) }
            .stageColumn()
            .background { RCColor.surface }
        StagePanel(isExpanded: $isExpanded, canExpand: metrics.canExpand) {
            if typeSize.isAccessibilitySize { stepper(compare).padding(.horizontal, -RCSpacing.sheetPadding) }
            switch model.tab {
            case .explanation: explanation(compare)
            case .yourMoves: table(compare, .yours, compare.yourLine.rows, CompareText.yourMoves(compare))
            case .legendMoves: table(compare, .legend, compare.legendLine.rows, CompareText.legendMoves(compare))
            case .practice: practice(compare)
            }
        }
        footer(compare)
    }

    private func opponent(_ compare: LegendCompare) -> some View {
        let player = compare.players[compare.you.opposite]
        return RCPlayerBar(RCPlayer(player.name, rating: player.ratingLabel, look: player.look), boardEdge: .bottom)
    }

    /// "Your line · Move 12.Ba4" with ‹ ›, and the way back to the split.
    private func stepper(_ compare: LegendCompare) -> some View {
        HStack(spacing: RCSpacing.s4) {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: model.side == .yours ? "Your line" : "\(compare.legend.name)’s line").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                Text(verbatim: model.positionLabel).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if let split = model.split, !model.isAtSplit || model.narration?.board != nil {
                RCButton("To the Split", kind: .text) { model.show(split) }
            }
            RCIconButton(.movePrevious, label: "Previous Move", kind: .ghost) { model.show(model.position - 1) }.disabled(model.position == 0)
            RCIconButton(.moveNext, label: "Next Move", kind: .ghost) { model.show(model.position + 1) }.disabled(model.position == model.last)
        }
        .padding(.leading, RCSpacing.screenMargin)
        .padding(.trailing, RCSpacing.s8)
        .frame(minHeight: RCSize.touchTarget)
        .stageColumn()
        .background { RCColor.surface }
        .overlay(alignment: .bottom) { RCRule(RCColor.borderSubtle) }
    }

    // MARK: Tabs

    @ViewBuilder private func explanation(_ compare: LegendCompare) -> some View {
        Text(verbatim: "\(compare.legend.title)\(compare.legend.year.map { " · \($0)" } ?? "")").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
        RCMoveProse(compare.paragraph).foregroundStyle(RCColor.text)
        if let chances = CompareText.chances(compare) {
            HStack(spacing: RCSpacing.s8) {
                if chances.isPending { RCSpinner() }
                Text(verbatim: chances.text).rcTextStyle(RCType.buttonSecondary)
            }
            .foregroundStyle(chances.isPending ? RCColor.textSoft : RCColor.text)
        }
        if model.isAtSplit, let split = compare.divergence, model.narration?.board == nil { key(split, compare.legend.name) }
        if let player = model.narration {
            NarrationView(player: player)
        } else {
            Text("Your moves and \(compare.legend.name)’s are in the other tabs.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        }
    }

    /// What the two arrows mean.
    private func key(_ split: LegendCompare.Divergence, _ name: String) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            arrow(CompareModel.yourArrow, "\(split.by == .user ? "You" : "The game"): \(split.moveLabel)\(split.userSan)")
            arrow(CompareModel.legendArrow, "\(name): \(split.moveLabel)\(split.legendSan)")
        }
    }

    private func arrow(_ color: RCColorValue, _ text: String) -> some View {
        HStack(spacing: RCSpacing.s8) {
            Rectangle().fill(color.color).frame(width: 16, height: 4)
            RCMoveProse(text, style: RCType.ui).foregroundStyle(RCColor.text)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func table(_ compare: LegendCompare, _ side: CompareModel.LineSide, _ rows: [LegendCompare.Line.Row], _ lead: String) -> some View {
        RCMoveProse(lead).foregroundStyle(RCColor.text)
        let legendSide = side == .legend ? compare.you : nil
        let splitRow = compare.divergence.map { (compare.startPly + $0.ply) / 2 + 1 }
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Text("").frame(width: 44)
                Text(verbatim: header(.white, compare, side)).frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: header(.black, compare, side)).frame(maxWidth: .infinity, alignment: .leading)
            }
            .rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft).lineLimit(1)
            .padding(.bottom, RCSpacing.s4)
            .accessibilityHidden(true)
            ForEach(rows, id: \.n) { row in
                let number = Int(row.n.filter(\.isNumber)) ?? 0
                if number == splitRow {
                    HStack(spacing: RCSpacing.s8) {
                        RCRule()
                        Text("Paths split here").rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft).fixedSize()
                        RCRule()
                    }
                    .padding(.vertical, RCSpacing.s4)
                }
                HStack(spacing: 0) {
                    Text(verbatim: row.n).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.textSoft).frame(width: 44, alignment: .leading)
                    move(row.w, number, .white, compare, side, isLegend: legendSide == .white)
                    move(row.b, number, .black, compare, side, isLegend: legendSide == .black)
                }
            }
        }
    }

    private func header(_ color: Side, _ compare: LegendCompare, _ side: CompareModel.LineSide) -> String {
        guard color == compare.you else { return color.name }
        return "\(color.name) · \(side == .yours ? "You" : compare.legend.name)"
    }

    @ViewBuilder private func move(
        _ san: String?, _ number: Int, _ color: Side, _ compare: LegendCompare, _ side: CompareModel.LineSide, isLegend: Bool
    ) -> some View {
        if let san {
            let position = (number - 1) * 2 + (color == .black ? 1 : 0) - compare.startPly + 1
            let isCurrent = model.side == side && model.position == position && model.narration?.board == nil
            Button { model.show(position, on: side) } label: {
                Text(verbatim: san).rcTextStyle(RCType.move)
                    .foregroundStyle(isLegend ? RCColor.sky500 : RCColor.text)
                    .padding(.horizontal, RCSpacing.s8)
                    .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget, alignment: .leading)
                    .background(isCurrent ? RCColor.accentSelection : .clear, ignoresSafeAreaEdges: [])
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(number)\(color == .white ? "." : "…")\(san)")
            .accessibilityAddTraits(isCurrent ? .isSelected : [])
        } else {
            Text("").frame(maxWidth: .infinity, minHeight: RCSize.touchTarget)
        }
    }

    @ViewBuilder private func practice(_ compare: LegendCompare) -> some View {
        Text(verbatim: CompareText.practice(compare)).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
        Text(verbatim: "Engine \(compare.practice.botElo) · untimed · not rated").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
    }

    private func footer(_ compare: LegendCompare) -> some View {
        var trailing: [RCControl] = []
        if services.session.flag("review-share"), services.session.isMember, compare.analysisStatus == .done {
            trailing.append(RCControl("Share Analysis", icon: .shareReview) { navigator.push(.reviewShare(ref: model.ref)) })
        }
        if services.session.flag("learn-v3") {
            trailing.append(RCControl("Another Legend Position", icon: .tabLearn) { navigator.push(.legendPositions) })
        }
        return RCReviewBar(leading: [], primary: .init("Practice from Here") { navigator.push(.practice(model.practice)) }, trailing: trailing).stageFooter()
    }

    private var skeleton: some View {
        GeometryReader { proxy in
            let metrics = StageMetrics(size: proxy.size, bars: RCSize.playerBar + RCSize.touchTarget * 2 + RCSize.reviewBar)
            RCSkeletonGroup {
                VStack(alignment: .leading, spacing: 0) {
                    RCPlayerBarSkeleton()
                    RCSkeleton(height: metrics.board).frame(width: metrics.board).frame(maxWidth: .infinity)
                    RCSkeleton(width: 240, height: 12).padding(RCSpacing.screenMargin)
                }
            }
        }
        .accessibilityLabel("Loading the comparison…")
    }
}

extension LegendCompareTab {
    static let shown: [Self] = [.explanation, .yourMoves, .legendMoves, .practice]
}

private struct NarrationView: View {
    let player: NarrationPlayer

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if player.hasAudio {
                HStack(spacing: RCSpacing.s12) {
                    RCIconButton(player.isPlaying ? .pauseMoves : .playMoves, label: player.isPlaying ? "Pause" : "Play", isLoading: player.isLoading) {
                        player.toggle()
                    }
                    VStack(alignment: .leading, spacing: RCSpacing.s4) {
                        RCProgressBar(player.length > 0 ? player.time / player.length : 0, label: "Narration")
                        Text(verbatim: "\(NarrationPlayer.clock(player.time)) / \(NarrationPlayer.clock(player.length)) · narrated")
                            .rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
                    }
                    RCButton("\(player.rate.formatted())×", kind: .control) { player.nextRate() }
                        .accessibilityLabel("Speed")
                        .accessibilityValue("\(player.rate.formatted())")
                }
            } else if player.hasFailed {
                Text("Audio unavailable. The text below is the same explanation.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            if let evaluation = player.board?.evaluation, !evaluation.words.isEmpty {
                Text(verbatim: evaluation.words).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
            }
            ForEach(Array(player.explanation.segments.enumerated()), id: \.offset) { index, segment in
                let isCurrent = player.board != nil && player.segment == index
                Button { player.open(index) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                        Text(verbatim: NarrationPlayer.clock(segment.startTime)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                        RCMoveProse(segment.narration).foregroundStyle(isCurrent || player.board == nil ? RCColor.text : RCColor.textSoft)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(RCSpacing.s8)
                    .background(isCurrent ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isCurrent ? .isSelected : [])
            }
        }
    }
}
