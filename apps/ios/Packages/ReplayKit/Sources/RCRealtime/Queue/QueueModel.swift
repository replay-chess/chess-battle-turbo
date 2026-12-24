import RCChess
import RCData

/// The search for an opponent as a state machine (port of apps/web/features/play/queue/queue-machine.ts). It holds no
/// words: the copy is the play feature's.
///
///     initializing → searching → widened ─┐
///          │              │ └→ matched → the game
///          │              ├→ timeout → creating → a game against the computer
///          │              ├→ cancelling → back to Play
///          │              └→ error (moved, stopped) · offline (joins again, the time goes on)
///          └→ error
public struct QueueModel: Hashable, Sendable {
    public enum State: String, Hashable, Sendable, CaseIterable {
        case initializing, searching, widened, cancelling, error, offline, timeout, creating, matched

        /// `queue:join` is sent again after every reconnect.
        public var isSearch: Bool { [.initializing, .searching, .widened].contains(self) }
    }

    public struct Failure: Hashable, Sendable {
        public enum Kind: Hashable, Sendable {
            case general
            /// There is a game to finish first.
            case inGame(ref: String?)
            /// Too many aborted games. `retryAt` is device time.
            case rateLimited(retryAt: Milliseconds)
            /// The search goes on on another device.
            case moved
            /// The app was away for too long.
            case stopped
            case botFailed(retryAt: Milliseconds?)
            /// The screen leaves for the paywall.
            case paywall
        }
        /// For analytics (`queue_error.code`).
        public enum Code: String, Hashable, Sendable {
            case timeout, connect, moved, `internal`
            case alreadyInGame = "already_in_game"
            case rateLimited = "rate_limited"
        }
        public var kind: Kind
        public var code: Code
    }

    /// The last answer of the server, with its clock as measured when it came.
    public struct Joined: Hashable, Sendable {
        public var ticket: QueueTicket
        /// Server minus device.
        public var offset: Milliseconds
        /// How long the answer took.
        public var answerTime: Milliseconds
    }

    public struct Widened: Hashable, Sendable {
        public var range: QueueRange
        /// Other time controls of the pool count too.
        public var merged: Bool
    }

    /// The only opponent there is, is the one just played: held back until `until` (server time).
    public struct Held: Hashable, Sendable {
        public var until: Milliseconds
        /// Seconds left when the message came.
        public var seconds: Int?
    }

    public struct Match: Hashable, Sendable {
        public var match: QueueMatch
        /// Server minus device.
        public var offset: Milliseconds
        public var receivedAt: Milliseconds

        /// Time until the game starts, for the device time `now`.
        public func remaining(at now: Milliseconds) -> Milliseconds { max(0, match.startsAt - (now + offset)) }
        /// The whole countdown.
        public var total: Milliseconds { max(1, match.startsAt - match.serverNow) }
    }

    public var state = State.initializing
    public var joined: Joined?
    /// When the search began, for the next `queue:join`: the wait and the wider range carry over.
    public var since: Milliseconds?
    public var widened: Widened?
    public var held: Held?
    public var match: Match?
    public var failure: Failure?
    /// How long the search was when nobody was found.
    public var searched: Milliseconds?
    /// The server restarts; the search comes back in a few seconds.
    public var isRestarting = false
    /// Rises with every new attempt: the controller then joins.
    public var attempt = 0
    /// The state that `cancelling` left.
    public var cancelledFrom: State?

    public init() {}

    /// How long the search runs, for the device time `now`.
    public func elapsed(at now: Milliseconds) -> Milliseconds {
        joined.map { max(0, now + $0.offset - $0.ticket.joinedAt) } ?? 0
    }

    public enum Event: Hashable, Sendable {
        case joined(QueueTicket, now: Milliseconds, sentAt: Milliseconds)
        case refused(AckCode, retryAfterMs: Milliseconds?, gameRef: String?, now: Milliseconds)
        case unanswered
        case connectFailed
        case status(QueueRange, merged: Bool)
        case held(until: Milliseconds, now: Milliseconds)
        case matched(QueueMatch, now: Milliseconds)
        case timeout(searched: Milliseconds)
        case moved
        case restarting
        case creationFailed
        case cancel
        case offline
        case online
        case retry
        case botStart
        case botFailed(retryAt: Milliseconds?)
        /// The app comes back after a time the server does not bridge.
        case stopped
    }

    public mutating func apply(_ event: Event) {
        switch event {
        case .joined(let t, let now, let sentAt):
            guard state.isSearch else { return }
            // A resumed search may already be past the time at which the range gets wider.
            let isWide = state == .widened || t.serverNow >= t.widenAt
            state = isWide ? .widened : .searching
            joined = Joined(ticket: t, offset: t.serverNow - now, answerTime: max(0, now - sentAt))
            since = t.joinedAt
            widened = isWide ? widened ?? Widened(range: t.range, merged: t.mergeAt.map { t.serverNow >= $0 } ?? false) : nil
            isRestarting = false
            failure = nil
        case .refused(let code, let retryAfterMs, let gameRef, let now):
            switch code {
            case .alreadyInGame: fail(.inGame(ref: gameRef), .alreadyInGame)
            case .rateLimited: fail(.rateLimited(retryAt: now + (retryAfterMs ?? 0)), .rateLimited)
            case .notMember, .paywall: fail(.paywall, .internal)
            default: fail(.general, .internal)
            }
        case .unanswered: fail(.general, .timeout)
        case .connectFailed:
            if state == .initializing { fail(.general, .connect) }
        case .status(let range, let merged):
            guard state == .searching || state == .widened else { return }
            state = .widened
            widened = Widened(range: range, merged: merged)
        case .held(let until, let now):
            guard state == .searching || state == .widened else { return }
            held = Held(until: until, seconds: joined.map { max(0, (until - (now + $0.offset) + 999) / 1000) })
        case .matched(let m, let now):
            // A match that came while this device was cancelling or offline still has to be played. A search that moved to
            // another device leaves the match to that one.
            guard ![.matched, .creating, .timeout].contains(state), failure?.kind != .moved else { return }
            state = .matched
            match = Match(match: m, offset: m.serverNow - now, receivedAt: now)
            failure = nil
            isRestarting = false
        case .timeout(let time):
            guard state.isSearch else { return }
            state = .timeout
            searched = time
            since = nil
            isRestarting = false
        case .moved: fail(.moved, .moved)
        case .restarting:
            if state.isSearch { isRestarting = true }
        case .creationFailed:
            guard state.isSearch else { return }
            fail(.general, .internal)
            since = nil
        case .cancel:
            guard state.isSearch || [.error, .offline, .timeout].contains(state) else { return }
            cancelledFrom = state
            state = .cancelling
        case .offline:
            guard state.isSearch || (state == .error && failure?.kind == .general) else { return }
            state = .offline
            isRestarting = false
        case .online:
            guard state == .offline else { return }
            state = .initializing
            attempt += 1
            failure = nil
        case .retry:
            guard state == .error || state == .timeout else { return }
            if case .botFailed = failure?.kind {
                state = .creating
                failure = nil
                return
            }
            // After "nobody found" this is a new search; after an error the server keeps the old wait if it can.
            if state == .timeout { since = nil }
            state = .initializing
            attempt += 1
            failure = nil
            widened = nil
            held = nil
            searched = nil
        case .botStart:
            if case .botFailed = failure?.kind {} else if state != .timeout { return }
            state = .creating
            failure = nil
        case .botFailed(let retryAt):
            guard state == .creating else { return }
            state = .error
            failure = Failure(kind: .botFailed(retryAt: retryAt), code: retryAt == nil ? .internal : .rateLimited)
        case .stopped:
            guard state.isSearch || state == .offline else { return }
            state = .error
            failure = Failure(kind: .stopped, code: .timeout)
            since = nil
            isRestarting = false
        }
    }

    private mutating func fail(_ kind: Failure.Kind, _ code: Failure.Code) {
        guard state.isSearch else { return }
        state = .error
        failure = Failure(kind: kind, code: code)
        isRestarting = false
    }
}
