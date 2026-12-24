import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// RV5: the end of a review, and what to do with it.
struct CompleteScreen: View {
    private let ref: String
    private let services: AppServices
    @State private var model: CompleteModel
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive

    init(ref: String, services: AppServices) {
        self.ref = ref
        self.services = services
        _model = State(initialValue: CompleteModel(ref: ref, api: services.api))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { navigator.pop() }, title: title) {}
            switch model.phase {
            case .ready(let page): content(page, CompleteText(page))
            case .loading: skeleton
            case .notDone:
                state { RCEmptyState("The Analysis Isn’t Ready Yet", message: "Come back when every move is graded.", icon: .tabReview, primary: openReview) }
            case .missing:
                state {
                    RCEmptyState(
                        "We Couldn’t Find That Review", message: "The link may be wrong, or this game isn’t one of yours.", art: .error404,
                        primary: .init("Back to My Games") { navigator.switchTab(.review); navigator.popToRoot() })
                }
            case .locked(let reason): state { MembersOnly(reason: reason).padding(RCSpacing.screenMargin) }
            case .failed(let error):
                state {
                    RCErrorState(
                        "Couldn’t Load This Page", message: "Your review is saved.", art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() }
                }
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task(id: isActive) { if isActive { await model.load() } }
    }

    private var title: String {
        if case .ready(let page) = model.phase { ReviewCopy.title(page.header.opponentName) } else { "Review" }
    }

    private var openReview: RCEmptyState.Action { .init("Open the Review") { navigator.replace(.review(ReviewLink(ref: ref))) } }

    private func state(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView { content().frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    // MARK: Content

    private func content(_ page: ReviewCompletePage, _ text: CompleteText) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s20) {
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: page.header.eyebrow).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: text.title).rcTextStyle(RCType.title).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    RCMoveProse(text.lead, style: RCType.bodyLarge).foregroundStyle(RCColor.textSoft)
                }
                tiles(text.tiles)
                rows(page, text)
                if !page.moments.isEmpty {
                    section("The moments") { ForEach(page.moments) { moment in momentRow(moment, page) } }
                } else if !page.standouts.isEmpty {
                    section("Your best moves") { ForEach(page.standouts) { standoutRow($0) } }
                }
                if let note = text.footnote { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            }
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            RCButton(CompleteText.primary(text.primary), icon: icon(text.primary), size: .large, fills: true) { run(text.primary) }
                .frame(maxWidth: 640 - RCSpacing.screenMargin * 2)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s8)
                .frame(maxWidth: .infinity)
                .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
                .overlay(alignment: .top) { RCRule() }
                .rcToastInset(RCSize.reviewBar)
        }
    }

    private func icon(_ primary: CompleteText.Primary) -> RCIcon? { if case .playAgain = primary { .tabPlay } else { nil } }

    private func run(_ primary: CompleteText.Primary) {
        switch primary {
        case .drill: if let reason = services.lockedReason { navigator.showPaywall(reason) } else { navigator.push(.trainSession(.game(ref))) }
        case .home:
            navigator.popToRoot()
            navigator.switchTab(.home)
        case .playAgain: navigator.switchTab(.play)
        }
    }

    private func tiles(_ tiles: [CompleteText.Tile]) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: RCSpacing.s8) { ForEach(tiles, id: \.label) { CompleteTile(tile: $0).fixedSize(horizontal: false, vertical: true) } }
            VStack(spacing: RCSpacing.s8) { ForEach(tiles, id: \.label) { CompleteTile(tile: $0) } }
        }
    }

    private func rows(_ page: ReviewCompletePage, _ text: CompleteText) -> some View {
        RCStack {
            if let open = text.open {
                RCRow(CompleteText.finishRow(open.count), icon: .forward) { review(moment: open.index) }
            }
            if services.session.flag("coach"), services.session.isMember {
                RCRow("Ask the Coach About This Game", icon: .askCoach) {
                    navigator.push(.coach(CoachLink(gameRef: ref, ply: page.moments.first?.ply, from: .complete)))
                }
            }
            if page.shareEnabled, services.session.isMember {
                RCRow("Share Analysis", icon: .shareReview) { navigator.push(.reviewShare(ref: ref)) }
            }
            if !page.moments.isEmpty {
                RCRow("Review Again", icon: .retry) { review(moment: 0) }
            }
            RCRow("Back to My Games", icon: .tabReview) {
                navigator.popToRoot()
                navigator.switchTab(.review)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
    }

    private func review(moment: Int?) { navigator.replace(.review(ReviewLink(ref: ref, moment: moment))) }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            RCStack { content() }
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
        }
    }

    // MARK: Moments

    private func momentRow(_ moment: ReviewCompletePage.Moment, _ page: ReviewCompletePage) -> some View {
        Button { review(moment: page.moments.firstIndex(of: moment)) } label: {
            CompletedMove(fen: moment.fenAfter, grade: moment.judgement.grade) {
                RCMoveProse(CompleteText.played(moment), style: RCType.button, pawnMoves: [moment.playedSan, moment.bestSan]).foregroundStyle(RCColor.text)
                if let why = moment.why0 {
                    RCMoveProse(why, style: RCType.ui, pawnMoves: [moment.bestSan]).foregroundStyle(RCColor.textSoft)
                }
                HStack(spacing: RCSpacing.s8) {
                    Text(verbatim: CompleteText.result(moment)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let inBank = moment.inBank { RCTag(inBank ? "Added" : "Not added", tone: inBank ? .good : .neutral) }
                }
            }
        }
        .buttonStyle(ArchiveRowStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens this moment")
    }

    private func standoutRow(_ move: ReviewCompletePage.Standout) -> some View {
        CompletedMove(fen: move.fenAfter, grade: move.judgement.grade) {
            Text(verbatim: move.moveLabel + move.san).rcTextStyle(RCType.move).foregroundStyle(RCColor.text)
            RCMoveProse(move.caption, style: RCType.ui).foregroundStyle(RCColor.textSoft)
        }
        .accessibilityElement(children: .combine)
    }

    private var skeleton: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s20) {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCSkeleton(width: 180, height: 10)
                    RCSkeleton(width: 220, height: 28)
                    RCSkeleton(height: 14)
                }
                HStack(spacing: RCSpacing.s8) { ForEach(0..<3, id: \.self) { _ in RCSkeleton(height: 72) } }
                RCSkeleton(height: 208)
                RCSkeleton(height: 96)
                Spacer()
            }
            .padding(RCSpacing.screenMargin)
        }
        .accessibilityLabel("Loading…")
    }
}

/// Value over label, as the page of a finished review has it.
private struct CompleteTile: View {
    let tile: CompleteText.Tile

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            Text(verbatim: tile.value).rcTextStyle(RCType.clock).foregroundStyle(RCColor.text)
            Text(verbatim: tile.label).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
        }
        .lineLimit(1)
        .padding(RCSpacing.s12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tile.label)
        .accessibilityValue(tile.value == "✓" ? "Yes" : tile.value)
    }
}

/// A small board after the move, seen by the person who made it, and words beside it.
private struct CompletedMove<Content: View>: View {
    let fen: String
    let grade: RCMoveGrade
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(alignment: .top, spacing: RCSpacing.s12))
        layout {
            RCMiniBoard(fen: fen, orientation: fen.contains(" w ") ? .black : .white, size: RCBoardTokens.miniDefault)
                .overlay(alignment: .topTrailing) { RCGradeBadge(grade).offset(x: 8, y: -8) }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s4) { content }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(RCSpacing.s12)
        .contentShape(.rect)
    }
}
