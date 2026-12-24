import Foundation
import RCBoard
import RCChess
import RCData
import RCRealtime

// Every sentence of the game screen (docs/native/analysis/03 §13 and §14, 10 §B.5 to B.10). `GameViewState` holds codes
// and numbers; this file turns them into words. Buttons are Title Case, sentences are sentence case.

/// Who sits where, seen from this device. A spectator sits behind White.
struct Seats: Hashable, Sendable {
    var me: Side
    var isSpectator: Bool
    var isBot: Bool
    var names: BySide<String>

    /// `playsAs`: in a legend's game the opponent has the name of the player whose moves the engine makes.
    init(_ state: GameState, playsAs: PlaysAs? = nil) {
        me = state.mySide ?? .white
        isSpectator = state.mySide == nil
        isBot = state.mode == .bot
        names = BySide(w: state.players.w.displayName, b: state.players.b.displayName)
        if let playsAs, !isSpectator { names[me.opposite] = playsAs.opponent }
    }

    var opponent: String { names[me.opposite] }
    var opponentSide: Side { me.opposite }
}

enum GameCopy {
    // MARK: Header

    static func title(_ state: GameState) -> String {
        guard state.mySide == nil else { return state.header.right }
        let speed = state.timeClass == .untimed ? "" : state.timeClass.rawValue.capitalized + " "
        return "Watching · \(speed)\(state.tc?.label ?? "untimed")"
    }

    /// The headline of a game that lives on this phone only.
    static func botTitle(_ name: String) -> String { "vs \(name) · unrated" }

    // MARK: Player bars

    static func note(_ bar: GameViewState.Bar, showsMaterial: Bool) -> RCPlayerNote? {
        let material = showsMaterial && bar.material > 0 ? "+\(bar.material) material" : nil
        switch bar.state {
        case .skeleton: return nil
        case .thinking: return RCPlayerNote("Thinking", pulses: true)
        case .waiting: return RCPlayerNote(bar.sub == .joinedNotConnected ? "Joined · not connected yet" : "Not joined yet", pulses: true)
        case .disconnected: return RCPlayerNote("Disconnected", isWarning: true)
        case .reconnecting: return RCPlayerNote("Reconnecting…", isWarning: true, pulses: true)
        case .ready: return RCPlayerNote("Ready")
        case .idle: break
        }
        guard let sub = bar.sub else { return material.map { RCPlayerNote($0) } }
        let text = note(sub, side: bar.side)
        if sub == .yourMove, let material { return RCPlayerNote("\(text) · \(material)") }
        return RCPlayerNote(text, isWarning: sub == .lowTime || sub == .check)
    }

    private static func note(_ sub: GameViewState.SubLine, side: Side) -> String {
        switch sub {
        case .yourMove: "Your move"
        case .yourMoveClockNotStarted: "Your move · clock not started"
        case .clockNotStarted: "Clock not started"
        case .clockStartsAfterYourMove: "Clock starts after your move"
        case .studyLocked: "Study · moves locked"
        case .study: "Study"
        case .rematchStudyLocked: "\(side.name) · moves locked"
        case .rematchStudy: "\(side.name) · study"
        case .premoveQueued: "Premove queued"
        case .check: "Check"
        case .promote: "Promote"
        case .lowTime: "Low time"
        case .notJoined: "Not joined yet"
        case .joinedNotConnected: "Joined · not connected yet"
        case .disconnected: "Disconnected"
        case .ready: "Ready"
        case .thinking: "Thinking"
        }
    }

    /// "1184", "1184?" while the rating is provisional.
    static func rating(_ value: Int, isProvisional: Bool) -> String { "\(value)\(isProvisional ? "?" : "")" }

    // MARK: Status line

    static func status(_ status: GameViewState.Status, _ seats: Seats, fen: String) -> String? {
        switch status {
        case .selectionHint(let square):
            guard let chess = try? Chess(fen: fen), let piece = chess[square] else { return nil }
            return GameText.castlingHint(chess, selected: square) ?? "\(piece.kind.name.capitalized) selected"
        case .firstMoveNote: return "Clocks start once both sides have made a first move."
        case .rematchYourNote(let side): return "Your first move as \(side.name) starts both clocks."
        case .check: return "Check · block, capture or move the king"
        case .choosePiece: return "Choose a piece · tap beside it to put the pawn back"
        case .promotionCancelled(let square): return "Promotion cancelled · the pawn is back on \(square)"
        }
    }

    // MARK: Messages

    static func moves(_ count: Int) -> String { count == 1 ? "1 move" : "\(count) moves" }

    /// The own moves until a draw can be offered again.
    static func movesUntil(_ ply: Int, now: Int) -> Int { max(1, (ply - now + 1) / 2) }

    /// "Rxd7": the move is not legal yet, so this is the piece, an x for a capture, and the square.
    static func premove(_ uci: String, fen: String) -> String {
        guard let move = UCIMove(uci) else { return uci }
        let pieces = FEN.pieces(fen)
        guard let piece = pieces[move.from] else { return move.to.name }
        let takes = pieces[move.to] != nil
        if piece.kind == .king, move.from.rank == move.to.rank, abs(move.from.file - move.to.file) == 2 {
            return move.to.file > move.from.file ? "O-O" : "O-O-O"
        }
        if piece.kind == .pawn { return takes ? "\(move.from.fileLetter)x\(move.to)" : move.to.name }
        return "\(piece.kind.letter)\(takes ? "x" : "")\(move.to)"
    }

    static let pairRatedCap = 3

    /// `graceSeconds`: how long the opponent has, for `.opponentDisconnected`.
    static func message(_ toast: GameToast, _ seats: Seats, _ state: GameState, graceSeconds: Int = 30) -> String? {
        let p = toast.params
        let opponent = seats.opponent
        func again() -> String { "You can offer again in \(moves(movesUntil(p.canOfferAtPly ?? 0, now: state.absolutePly)))." }
        switch toast.code {
        case .illegal: return p.text ?? "That move isn’t legal. The piece went back."
        case .rejected: return "Move not accepted. The board is back in sync with the server."
        case .premoveSet: return "Premove set: \(premove(p.uci ?? "", fen: state.fen)). Tap the piece again to cancel."
        case .premoveCancelled: return "Premove cancelled."
        case .drawDeclinedSelf: return "You declined the draw."
        case .drawDeclined: return "\(opponent) declined the draw. \(again())"
        case .drawCooldown: return again()
        case .rematchDeclined: return "\(opponent) declined the rematch."
        case .rematchExpired:
            switch p.reason {
            case "closed": return "The rematch window has closed. Start a new challenge with \(opponent) instead."
            case "unavailable": return "\(opponent) has left the game, so a rematch can’t be offered. Start a new challenge instead."
            case "left": return "Rematch offer expired: \(opponent) left."
            default: return "Rematch offer expired."
            }
        case .rematchAccepted: return "\(opponent) accepted. Colours swapped: you play \(seats.me.name)."
        case .rematchPaywall: return "\(opponent) can’t play a rematch right now."
        case .opponentDisconnected: return "\(opponent) disconnected. They have \(graceSeconds) seconds to reconnect."
        case .opponentReconnected: return "\(opponent) reconnected."
        case .reconnected: return p.san.map { "Back online. \($0) was sent." } ?? "Back online."
        case .outboxFull: return "One move is already queued."
        case .serverError: return "Something went wrong on the game server."
        case .rateLimited: return "Slow down a little."
        case .draining: return "The server is restarting. Try again in a minute."
        case .tookBack: return p.text ?? "Took back your last move."
        case .engineDeclinedDraw: return p.canOfferAtPly == nil ? "The engine declined the draw." : "The engine declined the draw. \(again())"
        case .engineDrawOffered: return "Draw offered. The engine is thinking it over."
        case .hint: return p.text
        case .pairCap: return "Casual: you’ve played \(pairRatedCap) rated games with them today."
        case .studyReconnect: return "Reconnecting… the study timer keeps running."
        }
    }

    static let locked = "Moves are locked during the study phase"

    // MARK: Zones

    enum Zone {
        static let studyNote = "Moves are locked while you plan. Then each side has 30 s for a first move."
        static let studyNoteShort = "Moves are locked while you plan."
        static let ready = "I’m Ready · Start When Both Are"
        static let loading = "Loading game"
        static let waiting = "Waiting for opponent"
        static let waitingNote = "The game starts when both of you are connected."
        static let reconnecting = "Reconnecting…"
        static let restartTitle = "Server update"
        static let restartNote = "Back in a few seconds · clocks are paused"
        static let awayTitle = "Opponent disconnected"
        static let clocksPending = "Clocks start once both sides have made a first move."
        /// Said before the first move of a game against a person: iOS ends the connection soon after the app is left.
        static let stay = "Stay in the app. Away for more than 30 seconds, and the game is lost."
        static let onThisPhone = "This game stays on this phone. It is not saved to your games and gets no review."
        static let abortNote = "No move by then and the game is aborted, unrated."
        static let errorTitle = "Lost sync with the game server"
        static let errorNote = "Your last move is safe. Reload to fetch the current position."
        static let endedTitle = "This game has already ended"
        static let engineTitle = "The engine couldn’t start on this device."
        static let otherWindow = "This game is open in another window"
        static let watchingNote = "Moves only · sound quiet"

        static func joinedNote(_ name: String, cancelAt: String?) -> String {
            "\(name) has joined. The game starts when they connect. "
                + (cancelAt.map { "If they haven’t connected by \($0), it is cancelled automatically." }
                    ?? "If they never do, it is cancelled automatically 30 minutes after they joined.")
        }

        static func reconnectNote(queued san: String?, isMyClockRunning: Bool) -> String? {
            let parts = [isMyClockRunning ? "Your clock is running." : nil, san.map { "\($0) is queued and will be sent when you’re back." }]
            let text = parts.compactMap { $0 }.joined(separator: " ")
            return text.isEmpty ? nil : text
        }

        static func awayNote(isTheirMove: Bool) -> String {
            isTheirMove
                ? "If they don’t come back in time, you win. Their clock keeps running."
                : "Your clock is running. If they don’t come back, you win."
        }
    }

    // MARK: Questions

    static func resignMessage(_ seats: Seats, _ state: GameState, isReviewed: Bool = true) -> String {
        if seats.isBot { return "The engine wins." }
        let review = isReviewed ? " The coach will still review it." : ""
        guard let stakes = state.stakes else { return state.rated ? "\(seats.opponent) wins.\(review)" : "This game isn’t rated.\(review)" }
        let points = abs(stakes.loss)
        if points == 0 { return "\(seats.opponent) wins and your rating stays the same.\(review)" }
        return "\(seats.opponent) wins and you lose about \(points) rating \(points == 1 ? "point" : "points").\(review)"
    }

    /// Before the first move of both sides, leaving costs nothing but the game; later it costs the game itself.
    static func leaveMessage(_ state: GameState) -> String {
        switch state.phase {
        case .study, .firstMove: "The game goes on without you. No first move from you, and it is aborted."
        default: "Your clock keeps running. If you are not back within 30 seconds, you lose the game."
        }
    }

    // MARK: Results

    struct Result: Hashable, Sendable {
        var outcome: RCResultOutcome
        var title: String
        var method: String

        /// The word above the title, for VoiceOver.
        var heading: String {
            switch outcome {
            case .victory: "Victory"
            case .defeat: "Defeat"
            case .draw: "Draw"
            case .cancelled: "Cancelled"
            case .watched, .neutral: "Result"
            }
        }
    }

    static func result(_ r: GameViewState.Result, _ seats: Seats, _ state: GameState, lastMove: String?) -> Result {
        let move = r.beforeFirstMove ? "before the first move" : "move \(r.moveNumber)"
        let opponent = seats.opponent
        if r.spectator {
            let versus = "\(seats.names.w) vs \(seats.names.b)"
            return Result(outcome: .watched, title: watchedTitle(r, seats), method: lastMove.map { "\(versus) · \($0)" } ?? versus)
        }
        let won = r.kind == .win
        let outcome: RCResultOutcome =
            switch r.kind {
            case .win: .victory
            case .loss: .defeat
            case .draw: .draw
            case .neutral: .neutral
            }
        func card(_ title: String, _ method: String) -> Result { Result(outcome: outcome, title: title, method: method) }
        switch r.method {
        case .checkmate: return card(won ? "You won by checkmate" : "\(opponent) won by checkmate", "Checkmate · \(move)")
        case .resignation: return card(won ? "\(opponent) resigned" : "You resigned", "Resignation · \(move)")
        case .timeout:
            return won
                ? card("You won on time", "\(opponent) ran out of time · \(move)") : card("You lost on time", "Your clock ran out · \(move)")
        case .timeoutVsInsufficient:
            let mine = flagged(state) == seats.me
            return card("Draw · timeout vs insufficient material", mine ? "Your clock ran out · \(move)" : "\(opponent) ran out of time · \(move)")
        case .stalemate: return card("Draw by stalemate", "Stalemate · \(move)")
        case .threefold: return card("Draw by repetition", "Threefold repetition · \(move)")
        case .fiftyMove: return card("Draw by 50-move rule", "50 moves without a capture or pawn move · \(move)")
        case .insufficientMaterial: return card("Draw · insufficient material", "\(GameText.material(state.fen)) · \(move)")
        case .agreement: return card("Draw agreed", "Draw by agreement · \(move)")
        case .abandoned:
            return won
                ? card("You won · \(opponent) left the game", "Opponent did not reconnect within 30 s")
                : card("You left the game", "You did not reconnect within 30 s")
        case .aborted:
            if r.abortedBy == .stale { return cancelled(seats, state) }
            let why =
                switch r.abortedBy {
                case .you: "You aborted the game"
                case .opponent: "Aborted by \(opponent)"
                case .noShow: "Opponent didn’t join"
                default: "No first move within 30 s"
                }
            return card("Game aborted", "\(why) · not rated")
        case nil:
            // A way to end that this build does not know.
            let title = r.winner == nil ? "The game is over" : won ? "You won" : "\(opponent) won"
            return card(title, move.prefix(1).uppercased() + move.dropFirst())
        }
    }

    private static func cancelled(_ seats: Seats, _ state: GameState) -> Result {
        guard state.mode == .friend else {
            return Result(outcome: .cancelled, title: "Game cancelled", method: "The game never started · not rated")
        }
        let who = state.friendSide == nil ? "Your friend" : state.friendSide == seats.me ? "You" : seats.opponent
        return Result(
            outcome: .cancelled, title: "Challenge cancelled",
            method: "\(who) joined but never connected, so it was cancelled after 30 minutes · not rated")
    }

    private static func watchedTitle(_ r: GameViewState.Result, _ seats: Seats) -> String {
        let winner = r.winner?.name ?? ""
        return switch r.method {
        case .checkmate: "\(winner) wins by checkmate"
        case .resignation: "\(winner) wins by resignation"
        case .timeout: "\(winner) wins on time"
        case .abandoned: "\(winner) wins · \(r.winner.map { seats.names[$0.opposite] } ?? "") left"
        case .aborted: "Game aborted"
        case .timeoutVsInsufficient: "Draw · timeout vs insufficient material"
        case .stalemate: "Draw by stalemate"
        case .threefold: "Draw by repetition"
        case .fiftyMove: "Draw by 50-move rule"
        case .insufficientMaterial: "Draw · insufficient material"
        case .agreement: "Draw agreed"
        case nil: winner.isEmpty ? "The game is over" : "\(winner) wins"
        }
    }

    private static func flagged(_ state: GameState) -> Side {
        if state.clocks.white <= 0, state.clocks.black > 0 { return .white }
        if state.clocks.black <= 0, state.clocks.white > 0 { return .black }
        return state.turn
    }

    /// "knightowl_88 won by checkmate on move 17."
    static func endedLine(_ r: GameViewState.Result?, _ seats: Seats) -> String? {
        guard let r else { return nil }
        if r.method == .aborted { return "The game was aborted before both sides moved." }
        let on = r.beforeFirstMove ? "before the first move" : "on move \(r.moveNumber)"
        guard let winner = r.winner else {
            let how =
                switch r.method {
                case .stalemate: "stalemate"
                case .threefold: "repetition"
                case .fiftyMove: "the 50-move rule"
                case .insufficientMaterial: "insufficient material"
                case .timeoutVsInsufficient: "timeout vs insufficient material"
                default: "agreement"
                }
            return "Drawn by \(how) \(on)."
        }
        let how =
            switch r.method {
            case .checkmate: " by checkmate"
            case .resignation: " by resignation"
            case .timeout: " on time"
            case .abandoned: " after the opponent left"
            default: ""
            }
        return "\(seats.names[winner]) won\(how) \(on)."
    }

    /// "Blitz 1184 → 1192 (+8)". `isProvisional` is the state after the game.
    static func ratingLine(pool: String, before: Int, after: Int, delta: Int, isProvisional: Bool) -> String {
        let change = delta > 0 ? "+\(delta)" : delta < 0 ? "−\(abs(delta))" : "0"
        return "\(pool.capitalized) \(before) → \(rating(after, isProvisional: isProvisional)) (\(change))"
    }

    /// "11.Bxb5+" of the move that led to `ply`, "start" for the start position.
    static func viewing(ply: Int, startPly: Int, sans: [String]) -> String {
        let index = ply - startPly - 1
        return sans.indices.contains(index) ? GameText.numbered(sans[index], ply: ply) : "the start"
    }

    // MARK: Creating games

    static func createError(_ error: APIError) -> String {
        if error.paywallReason != nil { return "A new game needs a membership." }
        if error.reason == "already_in_game" { return "Finish your game in progress first." }
        switch error.code {
        case .offline, .network: return "You’re offline. The new game didn’t start; try again when you’re back online."
        case .timeout: return "Starting is taking longer than usual. Try again."
        case .rateLimited: return "Too many new games. Try again in \(RCSeconds.text(error.retryAfter ?? .seconds(60)))."
        default: return "The new game didn’t start. Try again."
        }
    }

    static let challengeFailed = "Couldn’t create the challenge. Try again."
}

enum RCSeconds {
    /// "12 s", "2 min"
    static func text(_ duration: Duration) -> String {
        let seconds = max(1, Int(duration.components.seconds))
        return seconds < 90 ? "\(seconds) s" : "\((seconds + 59) / 60) min"
    }
}
