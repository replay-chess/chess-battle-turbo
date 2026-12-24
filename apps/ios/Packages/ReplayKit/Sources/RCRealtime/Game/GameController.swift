import Foundation
import RCChess
import RCData

/// One open game, whoever runs it: the server (`LiveGameController`) or this device (the bot game of the game feature).
/// The screen reads `game`, asks it for `viewState(serverNow:)`, and calls these methods. They never throw: a refused
/// command shows up as a toast or a changed state.
@MainActor
public protocol GameController: AnyObject, Observable {
    var game: ClientGame { get }
    /// The clock of whoever runs the game, milliseconds since 1970: the base of all clocks and countdowns.
    var serverNow: Milliseconds { get }

    /// What the person does on this screen only: select, look at old moves, open the promotion or resign sheet, close a toast.
    func act(_ action: GameAction)
    func move(_ uci: String)
    /// Nil takes the premove back.
    func premove(_ uci: String?)
    func ready()
    func abort()
    func resign()
    func offerDraw()
    func answerDraw(accept: Bool)
    func offerRematch()
    func answerRematch(accept: Bool)
    func cancelRematch()
    /// "Reload Game"
    func reload() async
}

extension GameController {
    public var view: GameViewState { game.viewState(serverNow: serverNow) }
    public func move(_ move: UCIMove) { self.move(move.uci) }
}

extension ClientGame {
    /// A player is in a game that runs: the screen stays on, and leaving asks first.
    public var isPlayingNow: Bool { state.mySide != nil && [.study, .firstMove, .playing].contains(state.phase) }
}

extension GameState {
    /// The part of the clock that needs the server's time.
    var isTimed: Bool { [.study, .firstMove, .playing].contains(phase) }
}

/// Names for moves on their way: `[A-Za-z0-9_-]{1,16}`, unique on this device for a long time.
@MainActor
enum ClientMoveID {
    private static var counter = Int.random(in: 0..<1_679_616)

    static func next() -> String {
        counter = (counter + 1) % 1_679_616  // 36^4
        let random = Int.random(in: 0..<2_176_782_336)  // 36^6
        return String("\(String(counter, radix: 36))-\(String(random, radix: 36))".prefix(16))
    }
}
