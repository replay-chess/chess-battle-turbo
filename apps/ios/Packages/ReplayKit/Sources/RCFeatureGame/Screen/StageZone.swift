import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The place under the moves that explains the moment: a message, one line of help, and the card of a special state.
struct StageZone: View {
    let stage: GameStage
    let game: ClientGame
    let view: GameViewState
    /// A short screen: the board needs the room more than the words do.
    var isCompact = false
    @Environment(\.navigator) private var navigator
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        let message = stage.message(view)
        VStack(spacing: RCSpacing.s8) {
            if let arena = game.state.tournament, stage.mySide != nil, view.zone != .result {
                ArenaStrip(arena: arena, stage: stage) { navigator.push(.tournament(slug: arena.slug, view: .standings)) }
            }
            if let message {
                RCBanner(message.text, kind: message.kind.banner, style: .note, dismiss: { stage.dismissMessage() })
                    .padding(.horizontal, RCSpacing.s16)
                    .transition(.opacity)
                    .accessibilityIdentifier("game-message")
            }
            if let status = view.status, let text = GameCopy.status(status, stage.seats, fen: game.state.fen), message == nil || status == .check {
                RCStatusLine(text, isUrgent: status == .check)
            }
            zone
        }
        .padding(.vertical, RCSpacing.s8)
        .frame(maxWidth: .infinity)
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: message?.text)
    }

    @ViewBuilder
    private var zone: some View {
        switch view.zone {
        case .none, .viewing, .loading, .result: EmptyView()
        case .waiting: waiting
        case .study: study
        case .abort: firstMove
        case .reconnect: reconnect
        case .opponentAway:
            RCGameZone(
                GameCopy.Zone.awayTitle, note: GameCopy.Zone.awayNote(isTheirMove: game.state.turn != stage.mySide),
                until: view.countdown.map { (stage.date($0.endsAt), 30) })
        case .error:
            RCGameZone(GameCopy.Zone.errorTitle, note: GameCopy.Zone.errorNote, button: .init("Reload Game", icon: .reload) { reload() })
        case .ended: EndedZone(stage: stage, view: view, isCompact: isCompact)
        case .spectating:
            RCStatusLine("\(max(1, game.state.spectators)) watching · \(GameCopy.Zone.watchingNote)")
        case .coach: CoachZone(stage: stage, game: game)
        }
    }

    private var waiting: some View {
        let friend = game.state.mode == .friend && view.opponent.sub == .joinedNotConnected
        let cancelAt = game.state.staleAt.map { stage.date($0).formatted(date: .omitted, time: .shortened) }
        return RCGameZone(
            friend ? "Waiting for \(stage.seats.opponent) to connect" : GameCopy.Zone.waiting,
            note: friend ? GameCopy.Zone.joinedNote(stage.seats.opponent, cancelAt: cancelAt) : GameCopy.Zone.waitingNote, isLoading: true,
            isWarning: false)
    }

    @ViewBuilder
    private var study: some View {
        if let study = game.state.study {
            let me = stage.mySide ?? .white
            let isReady = study.ready[me] || game.optimistic.ready
            let isRematch = game.state.rematchOf != nil && game.state.mode != .bot
            RCStudyZone(
                until: stage.date(study.endsAt), total: 30, title: isRematch ? "Rematch · study as \(me.name)" : "Study the position",
                note: studyNote(me), button: stage.isBot ? "I’m Ready" : GameCopy.Zone.ready, isReady: isReady,
                waiting: "Waiting for \(stage.seats.opponent)…"
            ) { stage.controller.ready() }
        }
    }

    private func studyNote(_ me: Side) -> String {
        if let playsAs = stage.playsAs { return LegendCopy.study(playsAs, toMove: game.state.turn) }
        guard let position = game.state.position else { return GameCopy.Zone.studyNote }
        if isCompact { return "\(position.name)\n\(GameCopy.Zone.studyNoteShort)" }
        let details = [position.event, position.year.map(String.init), position.afterLabel].compactMap { $0 }.joined(separator: " · ")
        return "\(position.name)\(details.isEmpty ? "" : " · \(details)")\n\(GameCopy.Zone.studyNoteShort)"
    }

    private var firstMove: some View {
        let isMine = game.state.firstMove?.side == stage.mySide
        let stay = game.state.moveList.isEmpty && stage.mySide != nil ? " \(GameCopy.Zone.stay)" : ""
        return RCGameZone(
            isMine ? "Make your first move" : "\(stage.seats.opponent)’s first move", note: GameCopy.Zone.abortNote + stay,
            until: view.countdown.map { (stage.date($0.endsAt), 30) }, isWarning: false)
    }

    @ViewBuilder
    private var reconnect: some View {
        if game.restartStage(serverNow: stage.controller.serverNow) != .none {
            RCGameZone(GameCopy.Zone.restartTitle, note: GameCopy.Zone.restartNote, isLoading: true, isWarning: false)
        } else {
            let isMine = game.state.tc != nil && game.state.clocks.run != nil && game.state.clocks.run == stage.mySide
            RCGameZone(
                GameCopy.Zone.reconnecting, note: GameCopy.Zone.reconnectNote(queued: game.outbox?.san, isMyClockRunning: isMine),
                until: stage.disconnectedSince.map { ($0 + 30, 30) }, isLoading: stage.disconnectedSince == nil,
                button: stage.canReload ? .init("Reload Game", icon: .reload) { reload() } : nil)
        }
    }

    private func reload() { Task { await stage.controller.reload() } }
}

extension GameToastKind {
    fileprivate var banner: RCBanner.Kind {
        switch self {
        case .good: .good
        case .warn: .warn
        case .info: .info
        case .bad: .bad
        }
    }
}

/// "Christmas Eve Arena · 18:42 left · you’re 3rd · 14 pts"
private struct ArenaStrip: View {
    let arena: GameTournament
    let stage: GameStage
    let open: @MainActor () -> Void

    var body: some View {
        HStack(spacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: arena.name).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Text(verbatim: ArenaCopy.strip(arena, now: stage.controller.serverNow)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            RCButton("Standings", kind: .control, size: .small, action: open).accessibilityLabel("Standings of \(arena.name)")
        }
        .padding(.horizontal, RCSpacing.s16)
    }
}

/// What a game against the engine has to say: its start, a hint, a problem.
private struct CoachZone: View {
    let stage: GameStage
    let game: ClientGame

    var body: some View {
        if let bot = game.bot {
            if bot.otherWindow {
                RCGameZone(GameCopy.Zone.otherWindow, button: .init("Play Here", icon: nil) { stage.device?.bot.retry() })
            } else if bot.engineError {
                RCGameZone(GameCopy.Zone.engineTitle, note: "Your game is safe.", button: .init("Try Again", icon: .retry) { stage.device?.bot.retry() })
            } else if let hint = bot.hint {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
                    RCIcon.hint.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.accent)
                    Text(verbatim: hint.text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, RCSpacing.s16)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("game-hint")
            } else if stage.device?.wasPaused == true {
                RCStatusLine(LegendCopy.paused)
            } else if let line = opening {
                Text(verbatim: line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                    .frame(maxWidth: RCSize.readableMaxWidth).padding(.horizontal, RCSpacing.s16)
            }
        }
    }

    /// Only until both sides moved.
    private var opening: String? {
        let plies = game.state.moveList.count
        guard plies < 2, let me = stage.mySide else { return nil }
        if !stage.isOnServer { return GameCopy.Zone.onThisPhone }
        if let legend = stage.legend, plies == 0 {
            return LegendCopy.opening(legend, memberMovesFirst: game.state.turn == me, isHero: legend.heroSide == me, isTimed: game.state.tc != nil)
        }
        return game.bot?.clocksPending == true ? GameCopy.Zone.clocksPending : nil
    }
}

/// A finished game that was opened again.
private struct EndedZone: View {
    let stage: GameStage
    let view: GameViewState
    let isCompact: Bool
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: GameCopy.Zone.endedTitle).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                if let line = GameCopy.endedLine(view.result, stage.seats) {
                    Text(verbatim: line).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
                if let rating = stage.ratingLine { Text(verbatim: rating).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text) }
                if stage.canHaveReview, stage.overModel.primary == nil {
                    Text(verbatim: "Too short to review.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
            }
            if isCompact {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: RCSpacing.s8) { buttons(fills: false) }
                    VStack(spacing: RCSpacing.s8) { buttons(fills: true) }
                }
            } else {
                buttons(fills: true)
            }
        }
        .padding(.horizontal, RCSpacing.s16)
        .frame(maxWidth: RCSize.readableMaxWidth)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("game-ended")
    }

    @ViewBuilder
    private func buttons(fills: Bool) -> some View {
        if stage.canHaveReview, let primary = stage.overModel.primary {
            RCButton(reviewTitle(primary), size: isCompact ? .medium : .large, fills: fills) { navigator.push(stage.reviewRoute) }
        }
        RCButton(stage.mySide == nil ? "Watch Another Game" : "New Game", kind: .secondary, fills: fills) {
            if stage.mySide == nil { stage.sheet = .watch } else { navigator.replace(stage.newGameRoute) }
        }
    }

    private func reviewTitle(_ primary: GameOverModel.Primary) -> String {
        if case .analysing(let percent) = primary { return "Open Review · analysing \(percent)%" }
        return GameOverModel.button(primary, hasCoach: stage.hasCoach)
    }
}
