import RCChess
import RCData

/// Where the person is in one arena: looking on, searching, paired or in a game (port of `reduceArena`,
/// apps/web/features/tournaments/arenaStore.ts). Times are the server's.
///
///     idle → searching → matched → inGame → idle
public struct ArenaEntry: Hashable, Sendable {
    public enum State: Hashable, Sendable { case idle, searching, matched, inGame }

    /// Why a search is over, when the person did not end it.
    public enum Banner: String, Hashable, Sendable {
        case ended, moved, removed
        /// The app went to the background.
        case left
    }

    /// The card with the opponent stays this long before the game opens by itself.
    static let matchedShown: Milliseconds = 5_000

    public var state = State.idle
    /// When the search began.
    public var since: Milliseconds?
    /// The server has not confirmed the search yet.
    public var isPending = false
    public var gameRef: String?
    /// The person's side in the new game.
    public var side: Side?
    public var opponent: TournamentPerson?
    /// "The Game of the Century, New York 1956"
    public var positionLabel: String?
    /// When the game opens by itself.
    public var opensAt: Milliseconds?
    public var banner: Banner?

    public init() {}

    /// The person's part of the answer to `tournament:watch`.
    public struct Mine: Hashable, Sendable {
        public var searchingSince: Milliseconds?
        public var gameRef: String?
    }

    public enum Event: Hashable, Sendable {
        case find(now: Milliseconds)
        /// `keepsSince`: the search was sent again after a reconnect.
        case found(since: Milliseconds, keepsSince: Bool)
        case findFailed
        case cancel
        case paired(gameRef: String, side: Side, opponent: TournamentPerson, positionLabel: String, at: Milliseconds)
        case searchEnded(Banner?)
        /// `isReport`: the server says so. The card of this very game then goes on counting.
        case inGame(ref: String, isReport: Bool)
        case gameEnded
        /// Nil: the person does not take part.
        case watched(Mine?)
        case dismissBanner
    }

    public mutating func apply(_ event: Event) {
        switch event {
        case .find(let now):
            guard state == .idle || state == .matched else { return }
            self = ArenaEntry()
            state = .searching
            since = now
            isPending = true
        case .found(let start, let keepsSince):
            guard state == .searching else { return }
            isPending = false
            if !keepsSince || since == nil { since = start }
        case .findFailed:
            if state == .searching { self = ArenaEntry() }
        case .cancel:
            if state == .searching || state == .matched { self = ArenaEntry() }
        case .paired(let ref, let side, let opponent, let label, let at):
            let searchedSince = state == .searching ? since : nil
            self = ArenaEntry()
            state = .matched
            since = searchedSince
            gameRef = ref
            self.side = side
            self.opponent = opponent
            positionLabel = label
            opensAt = at + Self.matchedShown
        case .searchEnded(let banner):
            guard state == .searching else { return }
            self = ArenaEntry()
            self.banner = banner
        case .inGame(let ref, let isReport):
            if isReport, gameRef == ref, state == .matched || state == .inGame { return }
            let (side, opponent) = gameRef == ref ? (side, opponent) : (nil, nil)
            self = ArenaEntry()
            state = .inGame
            gameRef = ref
            self.side = side
            self.opponent = opponent
        case .gameEnded:
            if state == .inGame || state == .matched { self = ArenaEntry() }
        case .watched(nil):
            if state == .searching { self = ArenaEntry() }
        case .watched(let mine?):
            if let ref = mine.gameRef {
                apply(.inGame(ref: ref, isReport: true))
            } else if let start = mine.searchingSince {
                state = .searching
                since = start
                isPending = false
                banner = nil
            } else if state == .inGame {
                self = ArenaEntry()
            }
        case .dismissBanner: banner = nil
        }
    }

    /// The server forgot the search (it restarted, or the connection was away for too long): it has to be sent again.
    func isForgotten(by mine: Mine?) -> Bool {
        state == .searching && !isPending && mine != nil && mine?.searchingSince == nil && mine?.gameRef == nil
    }
}
