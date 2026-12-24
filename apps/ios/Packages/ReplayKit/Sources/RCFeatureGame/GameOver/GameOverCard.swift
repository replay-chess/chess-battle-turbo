import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The end of a game: the result, what the review says, and the way to the next game.
struct GameOverCard: View {
    let stage: GameStage
    let view: GameViewState
    /// Runs what a button opens. In a sheet the sheet has to close first.
    var leave: (@escaping @MainActor () -> Void) -> Void = { $0() }
    @Environment(\.navigator) private var navigator

    var body: some View {
        if let result = stage.result(view) {
            VStack(spacing: 0) {
                GameOffers(stage: stage, view: view)
                if let message = stage.message(view) {
                    RCBanner(message.text, kind: .info, style: .note, dismiss: { stage.dismissMessage() })
                        .padding(.horizontal, RCSpacing.s16).padding(.top, RCSpacing.s8)
                }
                RCResultCard(
                    result.outcome, title: result.title, method: result.method, rating: stage.ratingLine, primary: primary, actions: actions
                ) { slots }
            }
            .accessibilityIdentifier("game-over")
        }
    }

    private var isAborted: Bool { stage.state.result?.method == .aborted }
    private var hasReview: Bool { stage.canHaveReview }

    // MARK: Review

    private var primary: RCReviewBar.Primary? {
        guard hasReview, !stage.isSavedOffline, let primary = stage.overModel.primary else { return nil }
        let title = GameOverModel.button(primary, hasCoach: stage.hasCoach)
        if case .analysing = primary { return .init(title, isDisabled: true) {} }
        return .init(title) { leave { navigator.push(stage.reviewRoute) } }
    }

    // MARK: Slots, in the order of the design: tournament, accuracy, coach, legend

    @ViewBuilder
    private var slots: some View {
        if stage.mySide != nil {
            if let arena = stage.state.tournament { arenaLine(arena) }
            if !stage.isOnServer {
                RCBanner("This game was only on this phone. It is not in your games, and there is no review of it.", kind: .info, style: .note)
            }
            if stage.isSavedOffline, stage.legend == nil {
                RCBanner("Saved on this phone. It goes to your games as soon as you’re back online.", kind: .info, style: .note)
            }
            if hasReview, !stage.isSavedOffline { ReviewSlots(model: stage.overModel) }
            if hasReview, stage.isOnServer, stage.overModel.primary == nil, stage.plies < GameOverModel.minimumPlies, stage.legend == nil {
                Text(verbatim: "Too short to review.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            if let legend = stage.legend, !isAborted { LegendTeaser(stage: stage, legend: legend) }
            if let comparison = stage.comparison, !isAborted {
                LegendComparisonSlot(comparison: comparison) {
                    leave { navigator.push(.legendCompare(ref: stage.ref)) }
                } replay: { path in
                    leave { navigator.open(path: path) }
                }
            }
            if let note = stage.rematchNote {
                Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            if let problem = stage.device?.createError.map(GameCopy.createError) ?? stage.challengeError {
                RCBanner(problem, kind: .bad, style: .note)
            }
            if let legend = stage.legend { legendLinks(legend) }
        }
    }

    @ViewBuilder
    private func arenaLine(_ arena: GameTournament) -> some View {
        let text: String =
            if isAborted { ArenaCopy.aborted }
            else if let report = stage.live?.report?.tournament, let me = stage.mySide {
                ArenaCopy.result(report, side: me, now: stage.controller.serverNow)
            } else if stage.wasEndedRecently { ArenaCopy.counting }
            else { arena.name }
        Text(verbatim: text).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
    }

    /// Restart and the way back stand below the card's three buttons.
    private func legendLinks(_ legend: LegendGame) -> some View {
        RCFlow(spacing: RCSpacing.s8) {
            RCButton("Restart", icon: .rematch, kind: .control, isLoading: stage.device?.creating == .restart) { again(.restart) }
            if !isAborted {
                if legend.entry == .legend, let person = legend.legend {
                    RCButton("Back to \(person.short)", kind: .control) { leave { navigator.replace(.legend(slug: person.slug)) } }
                } else {
                    RCButton("All Positions", kind: .control) { leave { navigator.replace(.legendPositions) } }
                }
            }
        }
    }

    // MARK: The next game

    private var actions: [RCControl] {
        guard let me = stage.mySide else { return [watch, share] }
        let s = stage.state
        if s.mode == .tournament {
            return [RCControl("Back to Tournament", icon: .tournaments) { leave { navigator.replace(stage.newGameRoute) } }] + (isAborted ? [] : [share])
        }
        if view.result?.abortedBy == .stale, s.mode == .friend {
            let back = RCControl("Back to Play", icon: .tabPlay) { leave { navigator.replace(.play()) } }
            return s.friendSide == me ? [back] : [freshLink, back]
        }
        if isAborted {
            if stage.isBot { return [rematch, newGame] }
            return s.mode == .online ? [RCControl("Find Another Opponent", icon: .tabPlay) { leave { navigator.replace(stage.newGameRoute) } }] : [newGame]
        }
        if let legend = stage.legend {
            let next = stage.reveal?.next ?? legend.next
            return [rematch] + (next.map { [nextPosition($0)] } ?? [newGame]) + [share]
        }
        if stage.isBot { return [rematch, newGame, share] }
        if s.rematch != nil { return [newGame, share] }
        return [stage.canRematch ? offerRematch : challenge, newGame, share]
    }

    private var rematch: RCControl {
        let color = stage.mySide?.opposite.name ?? ""
        return RCControl(
            "Rematch", icon: .rematch, isLoading: stage.device?.creating == .rematch, spoken: "Rematch, you play \(color)"
        ) { again(.rematch) }
    }

    private var offerRematch: RCControl { RCControl("Rematch", icon: .rematch) { stage.controller.offerRematch() } }

    private var challenge: RCControl {
        RCControl("Challenge", icon: .rematch, isLoading: stage.isChallenging, spoken: "New Challenge with \(stage.seats.opponent)") {
            Task { if let route = await stage.challengeAgain() { leave { navigator.replace(route) } } }
        }
    }

    private var freshLink: RCControl {
        RCControl("New Link", icon: .copyLink, isLoading: stage.isChallenging) {
            Task { if let route = await stage.challengeAgain(isFreshLink: true) { leave { navigator.replace(route) } } }
        }
    }

    private var newGame: RCControl { RCControl("New Game", icon: .tabPlay) { leave { navigator.replace(stage.newGameRoute) } } }
    private var share: RCControl { RCControl("Share", icon: .share, spoken: "Share or Download This Game") { leave { stage.sheet = .share } } }
    private var watch: RCControl { RCControl("Watch Another Game", icon: .spectate) { leave { stage.sheet = .watch } } }

    private func nextPosition(_ next: SlugTitle) -> RCControl {
        RCControl("Next", icon: .forward, spoken: "Next Position: \(next.title)") {
            leave { navigator.replace(.legendStart(slug: next.slug, entry: .next)) }
        }
    }

    private func again(_ kind: BotGameView.Creating) { Task { await stage.playAgain(kind) { reason in leave { navigator.showPaywall(reason) } } } }
}

/// How far the analysis is, then what it found.
private struct ReviewSlots: View {
    let model: GameOverModel

    var body: some View {
        switch model.accuracy {
        case .analysing(let line, let share):
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                Text(verbatim: line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                RCProgressBar(share, label: "Analysing your game")
            }
        case .done(let line): Text(verbatim: line).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
        case .paused(let line): Text(verbatim: line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        case nil: EmptyView()
        }
        if let line = model.coachLine {
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                HStack(spacing: RCSpacing.s8) {
                    Text(verbatim: "Coach").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    if model.coachLineVerified { RCTag("Verified", tone: .good, icon: .selected) }
                }
                Text(verbatim: line).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

/// What the legend played here.
private struct LegendTeaser: View {
    let stage: GameStage
    let legend: LegendGame

    var body: some View {
        let copy = LegendCopy.teaser(
            stage.reveal, hero: legend.heroName, myMoves: stage.myMoves, plies: stage.plies, isOffline: stage.isSavedOffline)
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            Text(verbatim: "Coach review").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
            if let head = copy.head {
                Text(verbatim: head).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
            } else {
                RCSkeleton(width: 220, height: RCSpacing.s16)
            }
            Text(verbatim: copy.body).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The member's moves beside the legend's.
private struct LegendComparisonSlot: View {
    let comparison: LegendSummary
    let compare: @MainActor () -> Void
    let replay: @MainActor (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCRule()
            Text(verbatim: "Legend comparison").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
            Text(verbatim: LegendCopy.comparison(comparison)).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            Text(verbatim: comparison.outcomeLine).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            if !comparison.rows.isEmpty { table }
            RCFlow(spacing: RCSpacing.s8) {
                RCButton("Compare with \(comparison.legendName)", icon: .compare, kind: .control, action: compare)
                if let path = comparison.replayHref, let title = LegendCopy.replay(comparison) {
                    RCButton(title, kind: .control) { replay(path) }
                }
            }
        }
    }

    private var table: some View {
        Grid(alignment: .leading, horizontalSpacing: RCSpacing.s16, verticalSpacing: RCSpacing.s6) {
            GridRow {
                Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                Text(verbatim: "You")
                Text(verbatim: comparison.legendName)
            }
            .rcTextStyle(RCType.overline)
            .foregroundStyle(RCColor.textSoft)
            ForEach(comparison.rows, id: \.n) { row in
                GridRow {
                    Text(verbatim: row.n).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: row.yours).foregroundStyle(row.mark == .split ? RCColor.warn : RCColor.text)
                    Text(verbatim: row.legend).foregroundStyle(row.mark == .match ? RCColor.textSoft : RCColor.text)
                }
                .rcTextStyle(RCType.move)
                .accessibilityElement(children: .combine)
            }
        }
    }
}
