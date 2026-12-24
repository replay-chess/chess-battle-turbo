package tech.playchess.replaychess.core.realtime.game

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameEnd
import tech.playchess.replaychess.core.data.model.GamePlayer
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RematchOffer
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.game.ClientGame.Optimistic.Previous
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.decode
import tech.playchess.replaychess.core.realtime.wire.get
import tech.playchess.replaychess.core.realtime.wire.isBotGame
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.remaining
import tech.playchess.replaychess.core.realtime.wire.serverCode
import tech.playchess.replaychess.core.realtime.wire.text
import tech.playchess.replaychess.core.realtime.wire.with

data class GameStep(val game: ClientGame, val effects: List<GameEffect>)

/**
 * One step of a game (port of `reduceClient`). Pure: the same input gives the same answer, and the effects say what the
 * owner must send or open.
 */
fun reduceGame(game: ClientGame, action: GameAction): GameStep {
    val out = mutableListOf<GameEffect>()
    val next = GameReducer(out).reduce(game, action)
    return GameStep(next, out)
}

private class GameReducer(private val out: MutableList<GameEffect>) {
    fun reduce(g: ClientGame, a: GameAction): ClientGame = when (a) {
        is GameAction.Replace -> replace(g, a.state, a.reason, a.now)
        is GameAction.Event -> event(g, a.event, a.now)
        is GameAction.Move -> move(g, a)
        is GameAction.MoveAck -> moveAck(g, a.clientMoveId, a.ack, a.now)
        is GameAction.MoveTimeout -> {
            if (g.pending?.clientMoveId == a.clientMoveId) out += GameEffect.Sync
            g
        }
        is GameAction.Illegal -> illegal(g, a.from, a.to, a.now)
        is GameAction.SetPremove -> setPremove(g, a.uci, a.now)
        is GameAction.ClearPremove -> when {
            g.premove == null -> g
            a.byViewer -> g.copy(premove = null, toast = toast(GameToastCode.PremoveCancelled, a.now, reason = "cancelled"))
            else -> g.copy(premove = null)
        }
        is GameAction.Connection -> connection(g, a)
        is GameAction.SyncFailed -> {
            val failures = g.syncFailures + 1
            val failed = failures >= GameTiming.SYNC_FAILURES_FOR_ERROR
            g.copy(
                syncFailures = failures,
                serverError = failed,
                toast = if (failed) toast(GameToastCode.ServerError, a.now) else g.toast,
            )
        }
        is GameAction.View -> {
            val live = a.ply == null || a.ply >= g.state.absolutePly
            g.copy(
                view = if (live) null else maxOf(g.state.startPly, a.ply),
                flashBackToLive = false,
                premove = if (live) g.premove else null,
            )
        }
        is GameAction.Select -> g.copy(selected = a.square)
        is GameAction.OpenPromotion -> g.copy(promotion = a.squares, promotionCancelled = null)
        is GameAction.ClosePromotion -> g.copy(
            promotion = null,
            promotionCancelled = if (a.cancelled && g.promotion != null) g.promotion.from else g.promotionCancelled,
        )
        is GameAction.ResignSheet -> g.copy(resignOpen = a.open)
        is GameAction.ClearToast -> g.copy(toast = null, promotionCancelled = null)
        is GameAction.ShowToast -> g.copy(toast = GameToast(a.code, a.now, a.params))
        is GameAction.OfferDraw -> offerDraw(g, a.now)
        is GameAction.AnswerDraw -> answerDraw(g, a.accept, a.now)
        is GameAction.OfferRematch -> offerRematch(g, a.serverNow)
        is GameAction.AnswerRematch -> answerRematch(g, a.accept)
        is GameAction.CancelRematch -> cancelRematch(g)
        is GameAction.Ready -> ready(g)
        is GameAction.ConfirmResign -> {
            out += GameEffect.Send(GameCommand.Resign)
            g.copy(resignOpen = false)
        }
        is GameAction.Abort -> {
            out += GameEffect.Send(GameCommand.Abort)
            g
        }
        is GameAction.Ack -> when (a.ack) {
            is CommandResult.Ok -> accepted(g, a.command, a.ack)
            is CommandResult.Failed -> refused(g, a.command, a.ack, a.now)
        }
        is GameAction.Bot -> g.copy(bot = a.view)
    }

    // Snapshots, and the move that waited for the connection.

    private fun replace(g: ClientGame, state: GameSnapshot, reason: GameAction.Reason, now: Long): ClientGame {
        val local = reason == GameAction.Reason.Local
        var next = g.copy(
            state = state,
            needsSync = false,
            syncFailures = 0,
            serverError = false,
            animate = local,
            lastServerMessageAt = if (local) g.lastServerMessageAt else now,
            pending = null,
            premove = if (local) g.premove else null,
            toast = if (local) g.toast else g.toast.withoutPremove(),
            optimistic = ClientGame.Optimistic(),
        )
        if (local) return next.copy(joined = true)
        if (reason != GameAction.Reason.Join) return next
        next = next.copy(joined = true, alreadyEnded = g.alreadyEnded || (!g.sawEnd && endedLongAgo(state, now)))
        if (g.disconnectedAt == null && g.outbox == null) return next
        next = next.copy(disconnectedAt = null, restartingAt = null, outbox = null)
        val waiting = g.outbox
            ?: return if (g.joined) next.copy(toast = toast(GameToastCode.Reconnected, now)) else next
        val applied = if (state.absolutePly == waiting.ply && canMoveNow(state, next.side)) GameRules.play(state, waiting.uci) else null
        if (applied == null) return next.copy(toast = toast(GameToastCode.Rejected, now))
        out += GameEffect.SendMove(waiting, premove = false)
        return next.copy(
            state = applied.state,
            pending = waiting,
            toast = toast(GameToastCode.Reconnected, now, san = waiting.san),
        )
    }

    private fun connection(g: ClientGame, a: GameAction.Connection): ClientGame {
        if (a.status == g.connection) return g
        val next = g.copy(connection = a.status)
        if (!next.isConnectionDown) return next
        return next.copy(disconnectedAt = g.disconnectedAt ?: a.now, premove = null, toast = g.toast.withoutPremove())
    }

    // Events. `seq` must be the next one; a gap asks for a snapshot, an old one is ignored.

    private fun event(g: ClientGame, ev: GameEvent, now: Long): ClientGame {
        val base = g.copy(lastServerMessageAt = now)
        when (ev) {
            is GameEvent.Spectators -> return base.copy(state = g.state.copy(spectators = ev.count))
            is GameEvent.Restarting -> return base.copy(restartingAt = ev.restartAt)
            is GameEvent.Error -> return base.copy(serverError = true, toast = toast(GameToastCode.ServerError, now))
            is GameEvent.Snapshot -> return replace(base, ev.state, GameAction.Reason.Snapshot, now)
            else -> Unit
        }
        val seq = ev.seq ?: return base
        if (seq <= g.state.seq) return base
        if (seq > g.state.seq + 1) return askForSnapshot(base)
        val s = g.state.copy(seq = seq)
        return inOrder(base.copy(state = s, animate = true), s, ev, now)
    }

    private fun askForSnapshot(g: ClientGame): ClientGame {
        if (!g.needsSync) out += GameEffect.Sync
        return g.copy(needsSync = true)
    }

    private fun inOrder(next: ClientGame, s: GameSnapshot, ev: GameEvent, now: Long): ClientGame {
        val me = next.side
        val undo = next.optimistic
        return when (ev) {
            is GameEvent.Phase -> next.copy(
                state = s.copy(
                    phase = ev.phase,
                    study = ev.study,
                    firstMove = ev.firstMove,
                    clocks = ev.clocks,
                    players = ev.study?.let { s.players.withReady(it.ready) } ?: s.players,
                ),
            )
            is GameEvent.StudyReady -> {
                val ready = (s.study?.ready ?: Sides(w = false, b = false)).with(ev.side, true)
                next.copy(
                    state = s.copy(study = s.study?.copy(ready = ready), players = s.players.withReady(ready)),
                    optimistic = if (ev.side == me) undo.copy(ready = false) else undo,
                )
            }
            is GameEvent.MoveApplied -> moveApplied(next, ev, now)
            is GameEvent.ClockSync -> next.copy(state = s.copy(clocks = ev.clocks, frozen = ev.frozen))
            is GameEvent.Presence -> presence(next, s, ev, now)
            is GameEvent.DrawOffered -> next.copy(
                state = s.copy(drawOffer = DrawOffer(ev.by, s.absolutePly)),
                optimistic = if (ev.by == me) undo.copy(draw = null) else undo,
            )
            is GameEvent.DrawDeclined -> {
                val offerer = ev.by.opposite
                next.copy(
                    state = s.copy(drawOffer = null, canOfferAtPly = s.canOfferAtPly.with(offerer, ev.canOfferAtPly)),
                    toast = if (offerer == me) {
                        toast(GameToastCode.DrawDeclined, now, canOfferAtPly = ev.canOfferAtPly)
                    } else {
                        next.toast
                    },
                    optimistic = if (ev.by == me) undo.copy(drawAnswer = null) else undo,
                )
            }
            is GameEvent.DrawCancelled -> next.copy(state = s.copy(drawOffer = null))
            is GameEvent.Ended -> next.copy(
                state = s.copy(
                    phase = GameTurnPhase.Ended,
                    result = GameEnd(ev.winner, ev.method, ev.ply, ev.endedAt, ev.abortedBy),
                    clocks = ev.clocks,
                    drawOffer = null,
                    study = null,
                    firstMove = null,
                    frozen = null,
                ),
                sawEnd = true,
                toast = null,
                premove = null,
                outbox = null,
                promotion = null,
                resignOpen = false,
                optimistic = ClientGame.Optimistic(),
            )
            is GameEvent.RematchOffered -> next.copy(
                state = s.copy(
                    rematch = RematchOffer(
                        by = ev.by,
                        expiresAt = ev.expiresAt ?: 0,
                        offersUsed = (s.rematch?.offersUsed ?: 0) + if (s.rematch?.by == ev.by) 0 else 1,
                    ),
                ),
                optimistic = if (ev.by == me) undo.copy(rematch = null) else undo,
            )
            is GameEvent.RematchDeclined -> {
                val mine = s.rematch?.by == me || undo.rematch != null
                next.copy(
                    state = s.copy(rematch = null),
                    toast = if (ev.by != me && mine) toast(GameToastCode.RematchDeclined, now) else next.toast,
                    optimistic = undo.withoutRematch(),
                )
            }
            is GameEvent.RematchCancelled -> next.copy(state = s.copy(rematch = null), optimistic = undo.withoutRematch())
            is GameEvent.RematchExpired -> next.copy(
                state = s.copy(rematch = null),
                toast = toast(GameToastCode.RematchExpired, now, reason = ev.reason),
                optimistic = undo.withoutRematch(),
            )
            is GameEvent.RematchStarted -> {
                out += GameEffect.Open(ev.newRef, accepted = false)
                next.copy(rematchStarted = ev.newRef)
            }
            // The result card reads the ratings and the review of `game:result`; the board does not change.
            is GameEvent.Result -> next
            is GameEvent.Snapshot, is GameEvent.Spectators, is GameEvent.Restarting, is GameEvent.Error -> next
        }
    }

    private fun presence(next: ClientGame, s: GameSnapshot, ev: GameEvent.Presence, now: Long): ClientGame {
        val before = s.players[ev.side]
        val state = s.copy(players = s.players.with(ev.side, before.copy(online = ev.online, graceEndsAt = ev.graceEndsAt)))
        // While a restart holds the game, presence changes are the restart itself, not a player who leaves or returns.
        val tell = next.side != null && ev.side != next.side && s.phase == GameTurnPhase.Playing && s.frozen == null
        val toast = when {
            tell && before.online && !ev.online ->
                toast(GameToastCode.OpponentDisconnected, now, graceEndsAt = ev.graceEndsAt ?: 0)
            tell && !before.online && ev.online -> toast(GameToastCode.OpponentReconnected, now)
            else -> next.toast
        }
        return next.copy(state = state, toast = toast)
    }

    private fun moveApplied(g: ClientGame, p: GameEvent.MoveApplied, now: Long): ClientGame {
        val s = g.state
        val me = g.side
        val ply = s.absolutePly
        fun GameSnapshot.withClocks() = copy(
            clocks = p.clocks,
            clocksMs = if (tc != null) clocksMs.take(maxOf(0, p.ply - startPly - 1)) + p.clocks[p.by] else clocksMs,
            drawOffer = if (p.drawOfferCleared) null else drawOffer,
        )
        // Our own move, shown before the server confirmed it. The event carries no clientMoveId.
        val pending = g.pending
        if (pending != null && pending.ply + 1 == p.ply && pending.uci == p.uci && ply == p.ply) {
            return g.copy(pending = null, state = s.withClocks())
        }
        if (p.ply != ply + 1) return askForSnapshot(g)
        val applied = GameRules.play(s, p.uci) ?: return askForSnapshot(g)
        val next = g.copy(
            pending = null,
            state = applied.state.withClocks(),
            flashBackToLive = g.flashBackToLive || (g.view != null && p.by != me),
        )
        val premove = g.premove
        if (premove == null || me == null || p.by == me || next.state.phase != GameTurnPhase.Playing || next.state.turn != me) {
            return next
        }
        val fired = GameRules.play(next.state, premove.uci)
            ?: return next.copy(premove = null, toast = toast(GameToastCode.PremoveCancelled, now, reason = "illegal"))
        val queued = QueuedMove("pm-${p.seq}-${premove.uci}", premove.uci, next.state.absolutePly, fired.san)
        out += GameEffect.SendMove(queued, premove = true)
        return next.copy(
            premove = null,
            state = fired.state.copy(clocks = next.state.clocks.copy(run = me.opposite)),
            pending = queued,
            toast = next.toast.withoutPremove(),
        )
    }

    // Own moves.

    private fun move(g: ClientGame, a: GameAction.Move): ClientGame {
        val s = g.state
        val me = g.side
        if (me == null || g.pending != null) return g
        val squares = GameRules.squares(a.uci) ?: return g
        if (!canMoveNow(s, me)) return g
        if (a.uci.length == 4 && GameRules.isPromotion(s.fen, squares)) return g.copy(promotion = squares)
        val applied = GameRules.play(s, a.uci) ?: return illegal(g, squares.from, squares.to, a.now)
        val queued = QueuedMove(a.clientMoveId, applied.uci, s.absolutePly, applied.san)
        val base = g.copy(promotion = null, selected = null, view = null, flashBackToLive = false)
        if (g.connection != RealtimeStatus.Live) {
            // Without a connection one move waits; the board shows it as a ghost.
            return if (g.outbox != null) base.copy(toast = toast(GameToastCode.OutboxFull, a.now)) else base.copy(outbox = queued)
        }
        var state = applied.state
        val control = s.tc
        if (s.phase == GameTurnPhase.Playing && control != null && s.clocks.run == me) {
            val left = s.clocks.remaining(me, a.serverNow) + control.incrementMs
            state = state.copy(
                clocks = s.clocks.with(me, left).copy(run = me.opposite, at = a.serverNow),
                clocksMs = s.clocksMs + left,
            )
        }
        // A move declines the opponent's open offer; the server does the same.
        if (state.drawOffer?.by == me.opposite) state = state.copy(drawOffer = null)
        out += GameEffect.SendMove(queued, premove = false)
        return base.copy(state = state, pending = queued, animate = true)
    }

    private fun illegal(g: ClientGame, from: String, to: String, now: Long): ClientGame {
        val names = Sides(g.state.players.w.displayName, g.state.players.b.displayName)
        val why = GameRules.explain(g.state.fen, from, to, g.side, names) ?: return g
        return g.copy(toast = toast(GameToastCode.Illegal, now, text = why.toast, reason = why.reason.id))
    }

    private fun moveAck(g: ClientGame, clientMoveId: String, ack: CommandResult, now: Long): ClientGame {
        val mine = g.pending?.clientMoveId == clientMoveId
        val s = g.state
        if (ack is CommandResult.Ok) {
            val seq = maxOf(s.seq, ack.payload.number("seq")?.toInt() ?: 0)
            if (!mine) return g.copy(state = s.copy(seq = seq))
            val clocks = ack.payload.child("clocks")?.decode(GameClocks.serializer()) ?: s.clocks
            val ply = ack.payload.number("ply")?.toInt() ?: 0
            val side = g.side
            val clocksMs = if (s.tc != null && ply != 0 && side != null) {
                s.clocksMs.take(maxOf(0, ply - s.startPly - 1)) + clocks[side]
            } else {
                s.clocksMs
            }
            return g.copy(pending = null, state = s.copy(seq = seq, clocks = clocks, clocksMs = clocksMs))
        }
        if (!mine) return g
        val refusal = ack as CommandResult.Failed
        val code = refusal.serverCode
        val next = g.copy(pending = null)
        val state = refusal.payload?.child("state")?.decode(GameSnapshot.serializer())
        if (state != null) {
            val replaced = replace(next, state, GameAction.Reason.Sync, now)
            if (code == SocketErrorCode.ENDED) return replaced
            return replaced.copy(toast = toast(GameToastCode.Rejected, now, serverCode = code))
        }
        out += GameEffect.Sync
        return if (code in QUIET) next else next.copy(toast = toast(GameToastCode.Rejected, now, serverCode = code))
    }

    private fun setPremove(g: ClientGame, uci: String, now: Long): ClientGame {
        val me = g.side ?: return g
        val s = g.state
        // Live games between people only, on the opponent's turn, with the live position on the board.
        if (s.isBotGame || s.phase != GameTurnPhase.Playing || s.turn == me || g.view != null) return g
        val squares = GameRules.squares(uci) ?: return g
        return g.copy(
            premove = Premove(uci, squares.from, squares.to),
            toast = toast(GameToastCode.PremoveSet, now, uci = uci),
        )
    }

    // Offers. Shown at once, taken back when the server refuses.

    private fun offerDraw(g: ClientGame, now: Long): ClientGame {
        val me = g.side
        val s = g.state
        if (me == null || s.phase != GameTurnPhase.Playing || s.drawOffer?.by == me) return g
        if (s.absolutePly < s.canOfferAtPly[me]) {
            return g.copy(toast = toast(GameToastCode.DrawCooldown, now, canOfferAtPly = s.canOfferAtPly[me]))
        }
        out += GameEffect.Send(GameCommand.DrawOffer)
        if (s.drawOffer != null) return g // Two offers at once are an agreement; the server ends the game.
        return g.copy(
            state = s.copy(drawOffer = DrawOffer(me, s.absolutePly)),
            optimistic = g.optimistic.copy(draw = Previous(null)),
        )
    }

    private fun answerDraw(g: ClientGame, accept: Boolean, now: Long): ClientGame {
        val me = g.side
        val s = g.state
        val offer = s.drawOffer
        if (me == null || offer == null || offer.by == me) return g
        out += GameEffect.Send(if (accept) GameCommand.DrawAccept else GameCommand.DrawDecline)
        if (accept) return g
        return g.copy(
            state = s.copy(
                drawOffer = null,
                canOfferAtPly = s.canOfferAtPly.with(me.opposite, s.absolutePly + GameTiming.DRAW_COOLDOWN_PLIES),
            ),
            toast = toast(GameToastCode.DrawDeclinedSelf, now),
            optimistic = g.optimistic.copy(drawAnswer = Previous(offer)),
        )
    }

    private fun offerRematch(g: ClientGame, serverNow: Long): ClientGame {
        val me = g.side
        val s = g.state
        if (me == null || s.phase != GameTurnPhase.Ended || s.rematch?.by == me) return g
        out += GameEffect.Send(GameCommand.RematchOffer)
        if (s.rematch != null) return g // Two offers at once start the game.
        return g.copy(
            state = s.copy(rematch = RematchOffer(me, serverNow + GameTiming.REMATCH, offersUsed = 1)),
            optimistic = g.optimistic.copy(rematch = Previous(null)),
        )
    }

    private fun answerRematch(g: ClientGame, accept: Boolean): ClientGame {
        val me = g.side
        val s = g.state
        val offer = s.rematch
        if (me == null || offer == null || offer.by == me) return g
        out += GameEffect.Send(if (accept) GameCommand.RematchAccept else GameCommand.RematchDecline)
        if (accept) return g
        return g.copy(state = s.copy(rematch = null), optimistic = g.optimistic.copy(rematchAnswer = Previous(offer)))
    }

    private fun cancelRematch(g: ClientGame): ClientGame {
        val me = g.side
        if (me == null || g.state.rematch?.by != me) return g
        out += GameEffect.Send(GameCommand.RematchCancel)
        return g.copy(
            state = g.state.copy(rematch = null),
            optimistic = g.optimistic.copy(rematch = Previous(g.state.rematch)),
        )
    }

    private fun ready(g: ClientGame): ClientGame {
        val me = g.side
        val s = g.state
        if (me == null || s.phase != GameTurnPhase.Study || s.study?.ready?.get(me) != false) return g
        out += GameEffect.Send(GameCommand.Ready)
        return g.withReady(me, true).let { it.copy(optimistic = it.optimistic.copy(ready = true)) }
    }

    private fun ClientGame.withReady(side: Side, value: Boolean): ClientGame {
        val study = state.study ?: return this
        val ready = study.ready.with(side, value)
        return copy(state = state.copy(study = study.copy(ready = ready), players = state.players.withReady(ready)))
    }

    // Answers to the offers.

    private fun accepted(g: ClientGame, command: GameCommand, ack: CommandResult.Ok): ClientGame {
        val o = g.optimistic
        return when (command) {
            GameCommand.DrawOffer -> g.copy(optimistic = o.copy(draw = null))
            GameCommand.DrawDecline -> g.copy(optimistic = o.copy(drawAnswer = null))
            GameCommand.RematchOffer -> {
                val expiresAt = ack.payload.number("expiresAt")
                val offer = g.state.rematch
                val rematch = if (offer != null && expiresAt != null && offer.by == g.side) offer.copy(expiresAt = expiresAt) else offer
                g.copy(state = g.state.copy(rematch = rematch), optimistic = o.copy(rematch = null))
            }
            GameCommand.RematchAccept -> {
                ack.payload.text("newRef")?.let { out += GameEffect.Open(it, accepted = true) }
                g
            }
            GameCommand.RematchDecline, GameCommand.RematchCancel -> g.copy(optimistic = o.withoutRematch())
            GameCommand.Ready -> g.copy(optimistic = o.copy(ready = false))
            else -> g
        }
    }

    private fun refused(g: ClientGame, command: GameCommand, ack: CommandResult.Failed, now: Long): ClientGame {
        val s = g.state
        val o = g.optimistic
        val code = ack.serverCode
        return when (command) {
            GameCommand.DrawOffer -> explained(
                if (o.draw != null) g.copy(state = s.copy(drawOffer = o.draw.value), optimistic = o.copy(draw = null)) else g,
                ack,
                now,
            )
            GameCommand.DrawDecline -> explained(
                if (o.drawAnswer != null && code != SocketErrorCode.NO_OFFER) {
                    g.copy(state = s.copy(drawOffer = o.drawAnswer.value), optimistic = o.copy(drawAnswer = null))
                } else {
                    g.copy(optimistic = o.copy(drawAnswer = null))
                },
                ack,
                now,
            )
            GameCommand.RematchOffer -> {
                val back = if (o.rematch != null) {
                    g.copy(state = s.copy(rematch = o.rematch.value), optimistic = o.copy(rematch = null))
                } else {
                    g
                }
                if (code !in REMATCH_CLOSED) return explained(back, ack, now)
                val opponentLeft = code == SocketErrorCode.NOT_ALLOWED && g.side?.let { !s.players[it.opposite].online } == true
                back.copy(
                    rematchClosed = true,
                    toast = toast(GameToastCode.RematchExpired, now, reason = if (opponentLeft) "unavailable" else "closed"),
                )
            }
            GameCommand.RematchDecline ->
                if (o.rematchAnswer != null && code != SocketErrorCode.NO_OFFER && code != SocketErrorCode.EXPIRED) {
                    explained(
                        g.copy(state = s.copy(rematch = o.rematchAnswer.value), optimistic = o.copy(rematchAnswer = null)),
                        ack,
                        now,
                    )
                } else {
                    g.copy(optimistic = o.copy(rematchAnswer = null))
                }
            GameCommand.RematchCancel ->
                if (o.rematch != null && code != SocketErrorCode.NO_OFFER) {
                    explained(g.copy(state = s.copy(rematch = o.rematch.value), optimistic = o.copy(rematch = null)), ack, now)
                } else {
                    g.copy(optimistic = o.copy(rematch = null))
                }
            GameCommand.Ready -> {
                val me = g.side
                if (!o.ready || me == null || s.study == null) return g
                explained(g.withReady(me, false).copy(optimistic = o.copy(ready = false)), ack, now)
            }
            GameCommand.RematchAccept, GameCommand.Resign, GameCommand.Abort, GameCommand.DrawAccept -> {
                if (code == SocketErrorCode.ENDED || code == SocketErrorCode.PHASE) out += GameEffect.Sync
                explained(g, ack, now)
            }
            GameCommand.Move, GameCommand.Sync -> explained(g, ack, now)
        }
    }

    /** The message for a refusal. */
    private fun explained(g: ClientGame, ack: CommandResult.Failed, now: Long): ClientGame = when (ack.serverCode) {
        SocketErrorCode.DRAW_COOLDOWN -> {
            val me = g.side
            val from = ack.payload?.number("canOfferAtPly")?.toInt() ?: me?.let { g.state.canOfferAtPly[it] } ?: 0
            g.copy(
                state = if (me != null) g.state.copy(canOfferAtPly = g.state.canOfferAtPly.with(me, from)) else g.state,
                toast = toast(GameToastCode.DrawCooldown, now, canOfferAtPly = from),
            )
        }
        SocketErrorCode.EXPIRED -> g.copy(toast = toast(GameToastCode.RematchExpired, now, reason = "timeout"))
        SocketErrorCode.PAYWALL -> g.copy(toast = toast(GameToastCode.RematchPaywall, now))
        SocketErrorCode.DRAINING -> g.copy(toast = toast(GameToastCode.Draining, now))
        SocketErrorCode.RATE_LIMITED -> g.copy(toast = toast(GameToastCode.RateLimited, now))
        SocketErrorCode.INTERNAL -> {
            out += GameEffect.Sync
            g
        }
        else -> g
    }

    private companion object {
        /** The snapshot that follows says enough. */
        val QUIET = setOf(SocketErrorCode.RATE_LIMITED, SocketErrorCode.PHASE, SocketErrorCode.ENDED)

        /** A rematch will not happen any more. */
        val REMATCH_CLOSED = setOf(SocketErrorCode.EXPIRED, SocketErrorCode.NOT_ALLOWED, SocketErrorCode.NOT_FOUND)
    }
}

/** Whether [side] may make a move on the board now. */
internal fun canMoveNow(s: GameSnapshot, side: Side?): Boolean = when {
    side == null || s.frozen != null -> false
    s.phase == GameTurnPhase.FirstMove -> s.firstMove?.side == side
    s.phase == GameTurnPhase.Playing -> s.turn == side
    else -> false
}

/** The message "Premove set" ends with the premove. */
private fun GameToast?.withoutPremove(): GameToast? = this?.takeUnless { it.code == GameToastCode.PremoveSet }

private fun ClientGame.Optimistic.withoutRematch() = copy(rematch = null, rematchAnswer = null)

private fun Sides<GamePlayer>.withReady(ready: Sides<Boolean>): Sides<GamePlayer> =
    Sides(w = w.copy(ready = ready.w), b = b.copy(ready = ready.b))

@Suppress("LongParameterList")
private fun toast(
    code: GameToastCode,
    now: Long,
    text: String? = null,
    reason: String? = null,
    uci: String? = null,
    san: String? = null,
    serverCode: String? = null,
    canOfferAtPly: Int? = null,
    graceEndsAt: Long? = null,
): GameToast = GameToast(code, now, GameToast.Params(text, reason, uci, san, serverCode, canOfferAtPly, graceEndsAt))
