import RCChess
import RCData
import RCRealtime

/// What the person hears, feels and is told when the game goes from one state to the next. Pure, so that every rule of
/// `docs/native/analysis/03` §12 and §15 has a test.
struct GameFeedback: Equatable {
    struct Sound: Equatable {
        var cue: SoundCue
        var gain = 1.0
    }

    var sounds: [Sound] = []
    var haptics: [HapticCue] = []
    var spoken: [String] = []
    /// The words may interrupt VoiceOver.
    var isUrgent = false

    static let opponentGain = 0.7

    /// `isLocal`: a game against the engine; there the start has no sound of its own.
    init(from old: ClientGame, to new: ClientGame, seats: Seats, ended: GameCopy.Result?) {
        guard old.state.ref == new.state.ref else { return }
        let me = new.state.mySide
        let hasEnded = old.state.phase != .ended && new.state.phase == .ended && old.joined

        for (move, isChecking) in Self.moves(from: old, to: new) {
            let isMine = move.side == me
            if new.animate, !hasEnded {
                if me != nil { sounds.append(Sound(cue: Self.cue(move), gain: isMine ? 1 : Self.opponentGain)) }
                if me != nil { haptics.append(isChecking && !isMine ? .check : move.isCapture ? .capture : .moveLanded) }
            }
            spoken.append(GameSpeech.move(move.san, by: move.side, seats))
            if isChecking, !isMine, me != nil { isUrgent = true }
        }
        if haptics.count > 1 { haptics.removeFirst(haptics.count - 1) }

        if hasEnded {
            sounds = [Sound(cue: .gameEnd)]
            haptics = []
            if let ended {
                spoken.append(GameSpeech.ended(ended))
                if me != nil {
                    haptics = [ended.outcome == .victory ? .gameWon : ended.outcome == .defeat ? .gameLost : .gameDrawn]
                }
            }
            return
        }
        guard me != nil, old.joined else { return }

        let begins = [.waiting, .study, .firstMove].contains(old.state.phase) && [.firstMove, .playing].contains(new.state.phase)
        if begins, new.state.moves.isEmpty, old.state.phase != .firstMove { sounds.insert(Sound(cue: .gameStart), at: 0) }
        if new.premove != nil, new.premove != old.premove { sounds.append(Sound(cue: .premove)) }
        if let toast = new.toast, toast != old.toast, toast.code == .illegal { sounds.append(Sound(cue: .illegal)) }

        if let offer = new.state.drawOffer, old.state.drawOffer == nil, offer.by != me {
            notify("\(seats.opponent) offers a draw.")
        }
        if let offer = new.state.rematch, old.state.rematch == nil, offer.by != me {
            notify("\(seats.opponent) wants a rematch.")
        }
        if new.state.phase == .playing, old.state.phase == .playing, let me {
            let was = old.state.players[me.opposite].online, now = new.state.players[me.opposite].online
            if was, !now, new.state.frozen == nil { notify("\(seats.opponent) disconnected.") }
            if !was, now { spoken.append("\(seats.opponent) reconnected.") }
        }
        if !old.isConnectionDown, new.isConnectionDown, new.isPlayingNow { spoken.append("Connection lost. Reconnecting.") }
        if let toast = new.toast, toast.code == .reconnected, toast != old.toast {
            spoken.append(toast.params.san.map { "Back online. \($0) was sent." } ?? "Back online.")
        }
    }

    private mutating func notify(_ text: String) {
        sounds.append(Sound(cue: .notify))
        haptics.append(.offerReceived)
        spoken.append(text)
    }

    /// The new moves, at most two: more than that is a snapshot after a reconnect.
    private static func moves(from old: ClientGame, to new: ClientGame) -> [(Move, Bool)] {
        let before = old.state.moveList, after = new.state.moveList
        guard old.joined, after.count > before.count, after.count - before.count <= 2, Array(after.prefix(before.count)) == before,
            var chess = try? Chess(fen: old.state.fen)
        else { return [] }
        return after.dropFirst(before.count).compactMap { uci in
            guard let move = chess.play(uci: uci) else { return nil }
            return (move, chess.isCheck)
        }
    }

    /// The first that fits: check, promotion, castling, capture, move.
    static func cue(_ move: Move) -> SoundCue {
        if move.san.contains("+") || move.san.contains("#") { return .check }
        if move.promotion != nil { return .promote }
        if move.castling != nil { return .castle }
        return move.isCapture ? .capture : .move
    }
}
