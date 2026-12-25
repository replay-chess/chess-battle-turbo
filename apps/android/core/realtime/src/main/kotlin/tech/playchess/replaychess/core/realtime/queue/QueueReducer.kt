package tech.playchess.replaychess.core.realtime.queue

import tech.playchess.replaychess.core.realtime.queue.QueueState.Cancelling
import tech.playchess.replaychess.core.realtime.queue.QueueState.Creating
import tech.playchess.replaychess.core.realtime.queue.QueueState.Error
import tech.playchess.replaychess.core.realtime.queue.QueueState.Initializing
import tech.playchess.replaychess.core.realtime.queue.QueueState.Matched
import tech.playchess.replaychess.core.realtime.queue.QueueState.Offline
import tech.playchess.replaychess.core.realtime.queue.QueueState.Searching
import tech.playchess.replaychess.core.realtime.queue.QueueState.Timeout
import tech.playchess.replaychess.core.realtime.queue.QueueState.Widened
import tech.playchess.replaychess.core.realtime.wire.SocketErrorCode

/** Everything that can happen to a search. `now` is the server clock of this phone. */
sealed interface QueueEvent {
    /** The answer to `queue:join`, which left at [sentAt]. */
    data class Joined(val ticket: QueueTicket, val now: Long, val sentAt: Long) : QueueEvent
    data class Refused(val code: String, val now: Long, val retryAfterMillis: Long? = null, val gameRef: String? = null) : QueueEvent
    data object NoAnswer : QueueEvent

    /** No connection for ten seconds. */
    data object NoConnection : QueueEvent
    data class RangeWidened(val range: QueueRange, val merged: Boolean) : QueueEvent
    data class HeldBack(val until: Long, val now: Long? = null) : QueueEvent
    data class Paired(val match: QueueMatch, val now: Long) : QueueEvent
    data class NobodyFound(val searchedMillis: Long) : QueueEvent

    /** Another device of this member searches now. */
    data object MovedAway : QueueEvent
    data object ServerRestarts : QueueEvent

    /** A pair was found, but the server could not create the game. */
    data object NoGame : QueueEvent
    data object Cancel : QueueEvent
    data object WentOffline : QueueEvent
    data object CameOnline : QueueEvent
    data object Retry : QueueEvent
    data object PlayBot : QueueEvent
    data class BotFailed(val detail: String? = null, val retryAt: Long? = null) : QueueEvent
}

fun reduceQueue(m: QueueModel, e: QueueEvent): QueueModel = when (e) {
    is QueueEvent.Joined -> if (m.state.isSearch) joined(m, e) else m
    is QueueEvent.Refused -> if (m.state.isSearch) m.failed(errorOf(e)) else m
    QueueEvent.NoAnswer -> if (m.state.isSearch) m.failed(QueueError(QueueErrorKind.Default, QueueErrorCode.Timeout)) else m
    QueueEvent.NoConnection -> if (m.state == Initializing) {
        m.copy(state = Error, error = QueueError(QueueErrorKind.Default, QueueErrorCode.Connect))
    } else {
        m
    }
    is QueueEvent.RangeWidened -> if (m.state == Searching || m.state == Widened) {
        m.copy(state = Widened, widened = QueueModel.Widened(e.range, e.merged))
    } else {
        m
    }
    is QueueEvent.HeldBack -> if (m.state == Searching || m.state == Widened) {
        val seconds = if (e.now != null && m.join != null) ceilSeconds(e.until - (e.now + m.join.offset)) else null
        m.copy(held = QueueModel.Held(e.until, seconds))
    } else {
        m
    }
    is QueueEvent.Paired -> paired(m, e)
    is QueueEvent.NobodyFound -> if (m.state.isSearch) {
        m.copy(state = Timeout, searchedMillis = e.searchedMillis, since = null, restarting = false)
    } else {
        m
    }
    QueueEvent.MovedAway -> if (m.state.isSearch) m.failed(QueueError(QueueErrorKind.Moved, QueueErrorCode.Moved)) else m
    QueueEvent.ServerRestarts -> if (m.state.isSearch) m.copy(restarting = true) else m
    QueueEvent.NoGame -> if (m.state.isSearch) {
        m.failed(QueueError(QueueErrorKind.Default, QueueErrorCode.Internal)).copy(since = null)
    } else {
        m
    }
    QueueEvent.Cancel -> if (m.state.isSearch || m.state == Error || m.state == Offline || m.state == Timeout) {
        m.copy(state = Cancelling, cancelledFrom = m.state)
    } else {
        m
    }
    QueueEvent.WentOffline -> if (m.state.isSearch || (m.state == Error && m.error?.kind == QueueErrorKind.Default)) {
        m.copy(state = Offline, restarting = false)
    } else {
        m
    }
    // Joins again from `since`, so the wait and the wider range carry over.
    QueueEvent.CameOnline -> if (m.state == Offline) m.copy(state = Initializing, attempt = m.attempt + 1, error = null) else m
    QueueEvent.Retry -> retry(m)
    QueueEvent.PlayBot -> if (m.state == Timeout || (m.state == Error && m.error?.kind == QueueErrorKind.BotFailed)) {
        m.copy(state = Creating, error = null)
    } else {
        m
    }
    is QueueEvent.BotFailed -> if (m.state == Creating) {
        val code = if (e.retryAt != null) QueueErrorCode.RateLimited else QueueErrorCode.Internal
        m.copy(state = Error, error = QueueError(QueueErrorKind.BotFailed, code, retryAt = e.retryAt, detail = e.detail))
    } else {
        m
    }
}

private fun QueueModel.failed(error: QueueError) = copy(state = Error, error = error, restarting = false)

private fun joined(m: QueueModel, e: QueueEvent.Joined): QueueModel {
    val ticket = e.ticket
    // A search that goes on may already be past the time at which the range widens.
    val isWide = m.state == Widened || ticket.serverNow >= ticket.widenAt
    val merged = ticket.mergeAt != null && ticket.serverNow >= ticket.mergeAt
    return m.copy(
        state = if (isWide) Widened else Searching,
        join = QueueModel.Join(ticket, offset = ticket.serverNow - e.now, answeredIn = maxOf(0, e.now - e.sentAt)),
        since = ticket.joinedAt,
        widened = if (isWide) m.widened ?: QueueModel.Widened(ticket.range, merged) else null,
        restarting = false,
        error = null,
    )
}

/**
 * A match that comes while the search is being cancelled, or while the phone was offline for a moment, still has to be played:
 * the opponent waits. When the search moved to another device, that device plays it.
 */
private fun paired(m: QueueModel, e: QueueEvent.Paired): QueueModel {
    if (m.state == Matched || m.state == Creating || m.state == Timeout) return m
    if (m.state == Error && m.error?.kind == QueueErrorKind.Moved) return m
    return m.copy(
        state = Matched,
        match = QueueModel.Match(e.match, offset = e.match.serverNow - e.now, receivedAt = e.now),
        error = null,
        restarting = false,
    )
}

private fun retry(m: QueueModel): QueueModel {
    if (m.state != Error && m.state != Timeout) return m
    if (m.error?.kind == QueueErrorKind.BotFailed) return m.copy(state = Creating, error = null)
    return m.copy(
        state = Initializing,
        attempt = m.attempt + 1,
        error = null,
        widened = null,
        held = null,
        // After a timeout it is a new search. After an error the server keeps the old wait if it can.
        since = if (m.state == Timeout) null else m.since,
        searchedMillis = null,
    )
}

private fun errorOf(e: QueueEvent.Refused): QueueError = when (e.code) {
    SocketErrorCode.ALREADY_IN_GAME -> QueueError(QueueErrorKind.InGame, QueueErrorCode.AlreadyInGame, gameRef = e.gameRef)
    SocketErrorCode.RATE_LIMITED ->
        QueueError(QueueErrorKind.RateLimited, QueueErrorCode.RateLimited, retryAt = e.now + (e.retryAfterMillis ?: 0))
    SocketErrorCode.NOT_MEMBER, SocketErrorCode.PAYWALL -> QueueError(QueueErrorKind.Paywall, QueueErrorCode.Internal)
    else -> QueueError(QueueErrorKind.Default, QueueErrorCode.Internal)
}
