import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The row of buttons at the bottom of the stage.
struct GameControls: View {
    let stage: GameStage
    let game: ClientGame
    let view: GameViewState
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        let controls = controls
        if !controls.isEmpty { RCControlBar(controls) }
    }

    private var controls: [RCControl] {
        switch view.actions {
        case .none, .waiting: [flip, more]
        case .study: [RCControl("Moves Locked", icon: .movesLocked, isDisabled: true) {}, flip, more]
        case .abort: [abort, flip, more]
        case .disabled: [flip, more]
        case .online: [back, next, draw, more]
        case .bot:
            if game.view != nil { [back, next, flip, more] }
            else if stage.legend != nil, stage.device?.bot.allowsAssists != true { [restart, draw, flip, more] }
            else { [hint, undo, draw, more] }
        case .spectating: [back, next, flip, more]
        case .over: [back, next, flip, result]
        }
    }

    private var back: RCControl { RCControl("Back", icon: .movePrevious, isDisabled: !stage.canStepBack, spoken: "Previous move") { stage.step(-1) } }
    private var next: RCControl { RCControl("Next", icon: .moveNext, isDisabled: !stage.canStepForward, spoken: "Next move") { stage.step(1) } }
    private var flip: RCControl { RCControl("Flip Board", icon: .flipBoard) { stage.isFlipped.toggle() } }
    private var abort: RCControl { RCControl("Abort Game", icon: .close) { stage.question = .abort } }

    private var draw: RCControl {
        RCControl(view.draw.sent ? "Offer Sent" : "Offer Draw", icon: .offerDraw, isOn: view.draw.sent, isDisabled: view.draw.disabled) {
            stage.controller.offerDraw()
        }
    }

    private var hint: RCControl {
        RCControl("Hint", icon: .hint, isOn: game.bot?.hint != nil, isDisabled: !isMyMove) {
            services.haptics.play(.select)
            stage.device?.bot.showHint()
        }
    }

    private var undo: RCControl {
        let hasMoved = stage.device?.bot.game.moves.contains { $0.side == stage.mySide } == true
        return RCControl("Undo", icon: .takeBack, isDisabled: !hasMoved || game.bot?.thinking == true, spoken: "Take back your last move") {
            stage.device?.bot.undo()
        }
    }

    private var restart: RCControl {
        RCControl("Restart", icon: .rematch, isLoading: game.bot?.creating == .restart, spoken: "Restart from the position") {
            // The first moves are quickly made again.
            if stage.myMoves >= 2 { stage.question = .restart } else { Task { await stage.playAgain(.restart) { navigator.showPaywall($0) } } }
        }
    }

    private var isMyMove: Bool { game.state.phase == .playing && game.state.turn == stage.mySide && game.bot?.otherWindow != true }

    private var more: RCControl {
        let isOn = services.prefs.value.sound.volume > 0
        let end = stage.canAbort(view) ? "Abort Game, " : stage.mySide != nil && game.isPlayingNow ? "Resign, " : ""
        return RCControl("More", icon: .more, spoken: "More: \(end)Flip Board, Sound \(isOn ? "on" : "off"), Board settings") {
            stage.sheet = .more
        }
    }

    private var result: RCControl { RCControl("Result", icon: .selected) { stage.showResult() } }
}

/// The offers of the opponent, and the own rematch offer that waits.
struct GameOffers: View {
    let stage: GameStage
    let view: GameViewState

    var body: some View {
        let seats = stage.seats
        switch view.bar {
        case .draw:
            RCOfferBar(
                seats.opponent, "offers a draw", onDecline: { stage.controller.answerDraw(accept: false) },
                onAccept: { stage.controller.answerDraw(accept: true) })
        case .rematchIn:
            RCOfferBar(
                seats.opponent, "wants a rematch · you’d play \(seats.me.opposite.name)", until: view.countdown.map { (stage.date($0.endsAt), 30) },
                onDecline: { stage.controller.answerRematch(accept: false) }, onAccept: { stage.controller.answerRematch(accept: true) })
        case .rematchOut:
            RCOfferBar(
                "Rematch offered", "· colours swap, you’ll play \(seats.me.opposite.name)", decline: "Cancel", accept: nil,
                onDecline: { stage.controller.cancelRematch() })
        case nil: EmptyView()
        }
    }
}
