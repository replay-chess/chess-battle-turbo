import Foundation
import RCChess
import RCData

// The rules of the open game: one function per case of the web's `reduceClient`
// (packages/game-core/src/client/reducer.ts), in the same order. Keep the two in step: the golden transcripts of
// packages/chess-fixtures/socket/transcripts run against both.

extension ClientGame {
    /// One step. `now` is the device's time. Returns what the controller has to do.
    public mutating func reduce(_ action: GameAction, now: Milliseconds) -> [GameEffect] {
        var out: [GameEffect] = []
        step(action, now, &out)
        return out
    }

    private mutating func step(_ action: GameAction, _ now: Milliseconds, _ out: inout [GameEffect]) {
        switch action {
        case .replace(let next, let reason): replace(next, reason, now, &out)
        case .event(let event): onEvent(event, now, &out)
        case .move(let uci, let id, let serverNow): localMove(uci, id, now, serverNow, &out)
        case .moveAck(let id, let ack): moveAck(id, ack, now, &out)
        case .moveTimeout(let id):
            if pending?.clientMoveId == id { out.append(.sync) }
        case .illegal(let squares):
            guard let board = try? Chess(fen: state.fen) else { return }
            let names = (state.players.w.displayName, state.players.b.displayName)
            let why = IllegalMove.explain(board, from: squares.from, to: squares.to, mover: state.mySide, names: names)
            toast = GameToast(.illegal, at: now, .init(
                text: why?.toast ?? "That move isn’t legal: the piece went back.",
                reason: (why?.reason ?? .fallback).rawValue))
        case .premove(let uci): setPremove(uci, now)
        case .clearPremove(let byUser):
            guard premove != nil else { return }
            premove = nil
            if byUser { toast = GameToast(.premoveCancelled, at: now, .init(reason: "cancelled")) }
        case .connection(let next): onConnection(next, now)
        case .syncFailed:
            syncFailures += 1
            serverError = syncFailures >= GameTiming.syncFailuresForError
            if serverError { toast = GameToast(.serverError, at: now) }
        case .view(let ply):
            // The earliest position to look at is the start position.
            if let ply, ply < state.absolutePly {
                view = max(state.startPly, ply)
                premove = nil
            } else {
                view = nil
            }
            flashBackToLive = false
        case .select(let square): selected = square
        case .openPromotion(let squares):
            promotion = squares
            promotionCancelled = nil
        case .closePromotion(let cancelled):
            if cancelled, let open = promotion { promotionCancelled = open.from }
            promotion = nil
        case .resignSheet(let open): resignOpen = open
        case .clearToast:
            toast = nil
            promotionCancelled = nil
        case .toast(let code, let params): toast = GameToast(code, at: now, params)
        case .offerDraw: offerDraw(now, &out)
        case .answerDraw(let accept): answerDraw(accept, now, &out)
        case .offerRematch(let serverNow): offerRematch(serverNow, &out)
        case .answerRematch(let accept): answerRematch(accept, &out)
        case .cancelRematch:
            guard let me = state.mySide, let offer = state.rematch, offer.by == me else { return }
            out.append(command(.rematchCancel))
            state.rematch = nil
            optimistic.rematch = .init(value: offer)
        case .ready: studyReady(&out)
        case .confirmResign:
            out.append(command(.resign))
            resignOpen = false
        case .abort: out.append(command(.abort))
        case .ack(let cmd, let ack): commandAck(cmd, ack, now, &out)
        case .bot(let view): bot = view
        }
    }

    private func command(_ c: GameCommand) -> GameEffect { .send(c, ["ref": .string(state.ref)]) }

    private func moveCommand(_ m: QueuedMove, premove: Bool) -> GameEffect {
        .send(.move, [
            "ref": .string(state.ref), "ply": .int(Int64(m.ply)), "uci": .string(m.uci),
            "clientMoveId": .string(m.clientMoveId), "premove": .bool(premove),
        ])
    }

    /// "Premove set: …" stays until its premove ends (fired, or dropped by a snapshot or a lost connection).
    private mutating func dropPremoveToast() {
        if toast?.code == .premoveSet { toast = nil }
    }

    private static func canMoveNow(_ s: GameState) -> Bool {
        guard let me = s.mySide, s.frozen == nil else { return false }
        return switch s.phase {
        case .firstMove: s.firstMove?.side == me
        case .playing: s.turn == me
        default: false
        }
    }

    // MARK: Snapshots and the outbox

    private mutating func replace(
        _ next: GameState, _ reason: GameAction.ReplaceReason, _ now: Milliseconds, _ out: inout [GameEffect]
    ) {
        let local = reason == .local
        state = next
        needsSync = false
        syncFailures = 0
        serverError = false
        animate = local
        pending = nil
        optimistic = Optimistic()
        if local {
            joined = true
            return
        }
        lastServerMessageAt = now
        premove = nil
        dropPremoveToast()
        guard reason == .join else { return }
        let wasJoined = joined
        joined = true
        if !sawEnd, Self.endedLongAgo(next, now: now) { alreadyEnded = true }
        guard disconnectedAt != nil || outbox != nil else { return }
        disconnectedAt = nil
        restartingAt = nil
        if let queued = outbox {
            outbox = nil
            if next.absolutePly == queued.ply, Self.canMoveNow(next), let applied = next.applying(queued.uci) {
                state = applied.state
                pending = queued
                toast = GameToast(.reconnected, at: now, .init(san: queued.san))
                out.append(moveCommand(queued, premove: false))
            } else {
                toast = GameToast(.rejected, at: now)
            }
        } else if wasJoined {
            toast = GameToast(.reconnected, at: now)
        }
    }

    private mutating func onConnection(_ next: RealtimeStatus, _ now: Milliseconds) {
        guard next != connection else { return }
        connection = next
        guard isConnectionDown else { return }
        disconnectedAt = disconnectedAt ?? now
        premove = nil
        dropPremoveToast()
    }

    // MARK: Events: the next `seq` is applied, a gap asks for a snapshot, an old one is ignored

    private mutating func onEvent(_ event: GameEvent, _ now: Milliseconds, _ out: inout [GameEffect]) {
        lastServerMessageAt = now
        switch event {
        case .spectators(let n):
            state.spectators = n
            return
        case .restarting(let at):
            restartingAt = at
            return
        case .failed:
            serverError = true
            toast = GameToast(.serverError, at: now)
            return
        case .snapshot(let s):
            replace(s, .snapshot, now, &out)
            return
        default: break
        }
        guard let seq = event.seq, seq > state.seq else { return }
        if seq > state.seq + 1 {
            askForSync(&out)
            return
        }
        let me = state.mySide
        let before = state
        state.seq = seq
        animate = true
        switch event {
        case .snapshot, .spectators, .failed, .restarting: break
        case .phase(_, let p):
            state.phase = p.phase
            state.study = p.study
            state.firstMove = p.firstMove
            state.clocks = p.clocks
            if let ready = p.study?.ready { state.setReady(ready) }
        case .studyReady(_, let side):
            var ready = state.study?.ready ?? BySide(w: false, b: false)
            ready[side] = true
            state.study?.ready = ready
            state.setReady(ready)
            if side == me { optimistic.ready = false }
        case .moveApplied(let m): moveApplied(m, now, &out)
        case .clockSync(_, let clocks, let frozen):
            state.clocks = clocks
            state.frozen = frozen
        case .presence(_, let p):
            state.players[p.side].online = p.online
            state.players[p.side].graceEndsAt = p.graceEndsAt
            // While a restart holds the game, players going and coming are the restart, not the opponent leaving.
            if me != nil, p.side != me, state.phase == .playing, state.frozen == nil {
                let wasOnline = before.players[p.side].online
                if wasOnline, !p.online {
                    toast = GameToast(.opponentDisconnected, at: now, .init(graceEndsAt: p.graceEndsAt ?? 0))
                } else if !wasOnline, p.online {
                    toast = GameToast(.opponentReconnected, at: now)
                }
            }
        case .drawOffered(_, let by):
            state.drawOffer = .init(by: by, ply: state.absolutePly)
            if by == me { optimistic.draw = nil }
        case .drawDeclined(_, let by, let canOfferAtPly):
            let offerer = by.opposite
            state.drawOffer = nil
            state.canOfferAtPly[offerer] = canOfferAtPly
            if offerer == me { toast = GameToast(.drawDeclined, at: now, .init(canOfferAtPly: canOfferAtPly)) }
            if by == me { optimistic.drawAnswer = nil }
        case .drawCancelled: state.drawOffer = nil
        case .ended(_, let e):
            state.phase = .ended
            state.result = e.result
            state.clocks = e.clocks
            state.drawOffer = nil
            state.study = nil
            state.firstMove = nil
            state.frozen = nil
            sawEnd = true
            toast = nil  // the messages of the running game end with it
            premove = nil
            outbox = nil
            promotion = nil
            resignOpen = false
            optimistic = Optimistic()
        case .result: break
        case .rematchOffered(_, let by, let expiresAt):
            let old = state.rematch
            state.rematch = .init(by: by, expiresAt: expiresAt, offersUsed: (old?.offersUsed ?? 0) + (old?.by == by ? 0 : 1))
            if by == me { optimistic.rematch = nil }
        case .rematchDeclined(_, let by):
            let mine = (before.rematch != nil && before.rematch?.by == me) || optimistic.rematch != nil
            state.rematch = nil
            if by != me, mine { toast = GameToast(.rematchDeclined, at: now) }
            clearRematchSlots()
        case .rematchCancelled:
            state.rematch = nil
            clearRematchSlots()
        case .rematchExpired(_, let reason):
            state.rematch = nil
            toast = GameToast(.rematchExpired, at: now, .init(reason: reason))
            clearRematchSlots()
        case .rematchStarted(_, let ref):
            out.append(.open(ref: ref, accepted: false))
            rematchStarted = ref
        }
    }

    private mutating func clearRematchSlots() {
        optimistic.rematch = nil
        optimistic.rematchAnswer = nil
    }

    private mutating func askForSync(_ out: inout [GameEffect]) {
        if !needsSync { out.append(.sync) }
        needsSync = true
    }

    private mutating func moveApplied(_ p: GameEvent.MoveApplied, _ now: Milliseconds, _ out: inout [GameEffect]) {
        let me = state.mySide
        let ply = state.absolutePly
        // The own optimistic move, confirmed by the broadcast before its ack (the broadcast carries no clientMoveId).
        if let own = pending, own.ply + 1 == p.ply, own.uci == p.uci, ply == p.ply {
            pending = nil
            takeClocks(of: p)
            return
        }
        guard p.ply == ply + 1, let applied = state.applying(p.uci) else {
            askForSync(&out)
            return
        }
        pending = nil
        state = applied.state
        takeClocks(of: p)
        if view != nil, p.by != me { flashBackToLive = true }  // stay on the viewed move

        // The premove is played at once when it is legal, else it ends.
        guard let queued = premove, let me, p.by != me, state.phase == .playing, state.turn == me else { return }
        premove = nil
        if let fired = state.applying(queued.uci) {
            let own = QueuedMove(clientMoveId: "pm-\(p.seq)-\(queued.uci)", uci: queued.uci, ply: state.absolutePly, san: fired.san)
            out.append(moveCommand(own, premove: true))
            let at = state.clocks.at
            state = fired.state
            state.clocks.run = me.opposite
            state.clocks.at = at
            pending = own
            dropPremoveToast()
        } else {
            toast = GameToast(.premoveCancelled, at: now, .init(reason: "illegal"))
        }
    }

    private mutating func takeClocks(of p: GameEvent.MoveApplied) {
        state.clocks = p.clocks
        state.recordClock(p.clocks[p.by], ply: p.ply)
        if p.drawOfferCleared == true { state.drawOffer = nil }
    }

    // MARK: Own moves

    private mutating func localMove(
        _ uci: String, _ clientMoveId: String, _ now: Milliseconds, _ serverNow: Milliseconds, _ out: inout [GameEffect]
    ) {
        guard let me = state.mySide, pending == nil, let move = GameRules.parse(uci), Self.canMoveNow(state) else { return }
        if move.promotion == nil, ChessRules.isPromotion(state.fen, from: move.squares.from, to: move.squares.to) {
            promotion = move.squares
            return
        }
        guard let applied = state.applying(uci) else {
            step(.illegal(move.squares), now, &out)
            return
        }
        let queued = QueuedMove(clientMoveId: clientMoveId, uci: applied.uci, ply: state.absolutePly, san: applied.san)
        promotion = nil
        selected = nil
        view = nil
        flashBackToLive = false
        guard connection == .live else {
            // One move at most waits for the connection. It is shown as a ghost, not played.
            if outbox != nil { toast = GameToast(.outboxFull, at: now) } else { outbox = queued }
            return
        }
        let old = state
        state = applied.state
        if old.phase == .playing, let tc = old.tc, old.clocks.run == me {
            let left = old.clocks.remaining(me, at: serverNow) + tc.incrementMs
            state.clocks[me] = left
            state.clocks.run = me.opposite
            state.clocks.at = serverNow
            state.clocksMs.append(left)
        }
        // Moving declines the opponent's open offer; the server does the same.
        if let offer = state.drawOffer, offer.by != me { state.drawOffer = nil }
        out.append(moveCommand(queued, premove: false))
        pending = queued
        animate = true
    }

    private mutating func moveAck(_ id: String, _ ack: Ack, _ now: Milliseconds, _ out: inout [GameEffect]) {
        let mine = pending?.clientMoveId == id
        switch ack {
        case .ok(let body):
            let fields = (try? body.decode(MoveAckFields.self)) ?? MoveAckFields()
            state.seq = max(state.seq, fields.seq ?? 0)
            guard mine, let me = state.mySide else { return }
            pending = nil
            if let clocks = fields.clocks { state.clocks = clocks }
            if let ply = fields.ply { state.recordClock(state.clocks[me], ply: ply) }
        case .refused(let error):
            guard mine else { return }
            pending = nil
            if let truth = error.state {
                replace(truth, .sync, now, &out)
                if error.code != .ended { toast = GameToast(.rejected, at: now, .init(ackCode: error.code)) }
                return
            }
            out.append(.sync)
            if ![.rateLimited, .phase, .ended].contains(error.code) {
                toast = GameToast(.rejected, at: now, .init(ackCode: error.code))
            }
        }
    }

    private mutating func setPremove(_ uci: String, _ now: Milliseconds) {
        // Only in a running game against a person, on their turn, at the live position.
        guard let me = state.mySide, state.mode != .bot, state.phase == .playing, state.turn != me, view == nil,
            let move = GameRules.parse(uci)
        else { return }
        premove = Premove(uci: uci, squares: move.squares)
        toast = GameToast(.premoveSet, at: now, .init(uci: uci))
    }

    // MARK: Offers, shown before the server answers

    private mutating func offerDraw(_ now: Milliseconds, _ out: inout [GameEffect]) {
        guard let me = state.mySide, state.phase == .playing, state.drawOffer?.by != me else { return }
        if state.absolutePly < state.canOfferAtPly[me] {
            toast = GameToast(.drawCooldown, at: now, .init(canOfferAtPly: state.canOfferAtPly[me]))
            return
        }
        out.append(command(.drawOffer))
        guard state.drawOffer == nil else { return }  // both offered: the server ends the game
        state.drawOffer = .init(by: me, ply: state.absolutePly)
        optimistic.draw = .init(value: nil)
    }

    private mutating func answerDraw(_ accept: Bool, _ now: Milliseconds, _ out: inout [GameEffect]) {
        guard let me = state.mySide, let offer = state.drawOffer, offer.by != me else { return }
        out.append(command(accept ? .drawAccept : .drawDecline))
        if accept { return }
        state.drawOffer = nil
        state.canOfferAtPly[me.opposite] = state.absolutePly + GameTiming.drawCooldownPlies
        toast = GameToast(.drawDeclinedSelf, at: now)
        optimistic.drawAnswer = .init(value: offer)
    }

    private mutating func offerRematch(_ serverNow: Milliseconds, _ out: inout [GameEffect]) {
        guard let me = state.mySide, state.phase == .ended, state.rematch?.by != me else { return }
        out.append(command(.rematchOffer))
        guard state.rematch == nil else { return }  // both offered: that accepts
        state.rematch = .init(by: me, expiresAt: serverNow + GameTiming.rematch, offersUsed: 1)
        optimistic.rematch = .init(value: nil)
    }

    private mutating func answerRematch(_ accept: Bool, _ out: inout [GameEffect]) {
        guard let me = state.mySide, let offer = state.rematch, offer.by != me else { return }
        out.append(command(accept ? .rematchAccept : .rematchDecline))
        if accept { return }
        state.rematch = nil
        optimistic.rematchAnswer = .init(value: offer)
    }

    private mutating func studyReady(_ out: inout [GameEffect]) {
        guard let me = state.mySide, state.phase == .study, var ready = state.study?.ready, !ready[me] else { return }
        out.append(command(.ready))
        ready[me] = true
        state.study?.ready = ready
        state.setReady(ready)
        optimistic.ready = true
    }

    // MARK: Answers

    private mutating func commandAck(_ cmd: GameCommand, _ ack: Ack, _ now: Milliseconds, _ out: inout [GameEffect]) {
        switch ack {
        case .ok(let body): accepted(cmd, body, &out)
        case .refused(let error): refused(cmd, error, now, &out)
        }
    }

    private mutating func accepted(_ cmd: GameCommand, _ body: JSONValue, _ out: inout [GameEffect]) {
        switch cmd {
        case .drawOffer: optimistic.draw = nil
        case .drawDecline: optimistic.drawAnswer = nil
        case .rematchOffer:
            if let at = body["expiresAt"]?.intValue, let me = state.mySide, state.rematch?.by == me {
                state.rematch?.expiresAt = at
            }
            optimistic.rematch = nil
        case .rematchAccept:
            if let ref = body["newRef"]?.stringValue { out.append(.open(ref: ref, accepted: true)) }
        case .rematchDecline, .rematchCancel: clearRematchSlots()
        case .ready: optimistic.ready = false
        case .move, .sync, .abort, .resign, .drawAccept: break
        }
    }

    private mutating func refused(_ cmd: GameCommand, _ error: AckError, _ now: Milliseconds, _ out: inout [GameEffect]) {
        let me = state.mySide
        switch cmd {
        case .drawOffer:
            if let previous = optimistic.draw {
                state.drawOffer = previous.value
                optimistic.draw = nil
            }
        case .drawDecline:
            // `no_offer`: it is gone anyway. Anything else puts the bar back.
            if let previous = optimistic.drawAnswer, error.code != .noOffer { state.drawOffer = previous.value }
            optimistic.drawAnswer = nil
        case .rematchOffer:
            if let previous = optimistic.rematch {
                state.rematch = previous.value
                optimistic.rematch = nil
            }
            // A late offer is refused with a reason the card shows, never a silent "offered" that reached nobody.
            if [.expired, .notAllowed, .notFound].contains(error.code) {
                let left = error.code == .notAllowed && me.map { !state.players[$0.opposite].online } == true
                rematchClosed = true
                toast = GameToast(.rematchExpired, at: now, .init(reason: left ? "unavailable" : "closed"))
                return
            }
        case .rematchDecline:
            guard let previous = optimistic.rematchAnswer, error.code != .noOffer, error.code != .expired else {
                optimistic.rematchAnswer = nil
                return
            }
            state.rematch = previous.value
            optimistic.rematchAnswer = nil
        case .rematchCancel:
            guard let previous = optimistic.rematch, error.code != .noOffer else {
                optimistic.rematch = nil
                return
            }
            state.rematch = previous.value
            optimistic.rematch = nil
        case .ready:
            guard optimistic.ready, let me, var ready = state.study?.ready else { return }
            ready[me] = false
            state.study?.ready = ready
            state.setReady(ready)
            optimistic.ready = false
        case .rematchAccept, .resign, .abort, .drawAccept:
            if error.code == .ended || error.code == .phase { out.append(.sync) }
        case .move, .sync: break
        }
        explain(error, now, &out)
    }

    private mutating func explain(_ error: AckError, _ now: Milliseconds, _ out: inout [GameEffect]) {
        let me = state.mySide
        switch error.code {
        case .drawCooldown:
            let ply = error.canOfferAtPly ?? me.map { state.canOfferAtPly[$0] } ?? 0
            if let me { state.canOfferAtPly[me] = ply }
            toast = GameToast(.drawCooldown, at: now, .init(canOfferAtPly: ply))
        case .expired: toast = GameToast(.rematchExpired, at: now, .init(reason: "timeout"))
        case .paywall: toast = GameToast(.rematchPaywall, at: now)
        case .draining: toast = GameToast(.draining, at: now)
        case .rateLimited: toast = GameToast(.rateLimited, at: now)
        case .internal: out.append(.sync)
        default: break
        }
    }
}

extension GameState {
    /// This state after a move, and the move's names. Nil when it is illegal.
    func applying(_ uci: String) -> (state: GameState, uci: String, san: String, captured: Bool)? {
        guard let m = GameRules.apply(uci, startFen: startFen, moves: moveList) else { return nil }
        var next = self
        next.moves = moves.isEmpty ? m.uci : moves + " " + m.uci
        next.fen = m.fen
        next.turn = m.turn
        next.inCheck = m.inCheck
        return (next, m.uci, m.san, m.captured)
    }

    mutating func setReady(_ ready: BySide<Bool>) {
        players.w.ready = ready.w
        players.b.ready = ready.b
    }

    /// `clocksMs[i]` is the mover's clock after the move i + 1 of this game.
    mutating func recordClock(_ value: Milliseconds, ply: Int) {
        guard tc != nil else { return }
        clocksMs = Array(clocksMs.prefix(max(0, ply - startPly - 1))) + [value]
    }
}
