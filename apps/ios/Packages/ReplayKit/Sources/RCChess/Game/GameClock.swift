/// Clock arithmetic. Times are whole milliseconds; `now` and `Clocks.at` must come from the same clock.
extension Clocks {
    public static func initial(_ milliseconds: Milliseconds, at: Milliseconds) -> Clocks {
        Clocks(white: milliseconds, black: milliseconds, at: at)
    }

    /// What `side` has left at `now`; below zero when its time ran out.
    public func rawRemaining(_ side: Side, at now: Milliseconds) -> Milliseconds {
        self[side] - (run == side ? now - at : 0)
    }

    /// What to show: never below zero.
    public func remaining(_ side: Side, at now: Milliseconds) -> Milliseconds { max(0, rawRemaining(side, at: now)) }

    /// The same clocks with the values of `now`.
    public func settled(at now: Milliseconds) -> Clocks {
        Clocks(white: rawRemaining(.white, at: now), black: rawRemaining(.black, at: now), run: run, at: now)
    }

    /// Both clocks stopped at `now`.
    public func stopped(at now: Milliseconds) -> Clocks {
        Clocks(white: remaining(.white, at: now), black: remaining(.black, at: now), run: nil, at: now)
    }

    /// The values as they are, counting down for `side` from `now`.
    public func running(_ side: Side?, from now: Milliseconds) -> Clocks {
        Clocks(white: white, black: black, run: side, at: now)
    }

    /// When the running side's time is over, or nil when no clock runs.
    public var flagTime: Milliseconds? { run.map { at + self[$0] } }

    public enum MoveCharge: Hashable, Sendable {
        /// The time was over before the move; `remaining` is zero or less.
        case flagged(remaining: Milliseconds)
        case charged(ChargedMove)
    }

    public struct ChargedMove: Hashable, Sendable {
        /// After the move, the other side running.
        public var clocks: Clocks
        /// What the mover has left, increment included.
        public var left: Milliseconds
        public var spent: Milliseconds
        public var lagCredit: Milliseconds
    }

    /// Takes the time since the turn began from the mover, adds the increment and starts the other clock. A move at
    /// exactly zero is too late.
    ///
    /// The server also gives a lag credit and charges a premove at least 100 ms; a game on this device has neither.
    public func charging(
        _ mover: Side, at now: Milliseconds, increment: Milliseconds, isPremove: Bool = false,
        lagCredit: Milliseconds = 0
    ) -> MoveCharge {
        let elapsed = run == mover ? now - at : 0
        let spent = max(isPremove ? 100 : 0, elapsed - lagCredit)
        let left = self[mover] - spent
        guard left > 0 else { return .flagged(remaining: left) }
        var clocks = settled(at: now)
        clocks[mover] = left + increment
        clocks.run = mover.opposite
        return .charged(
            ChargedMove(
                clocks: clocks, left: left + increment, spent: spent, lagCredit: min(lagCredit, max(0, elapsed))))
    }

    /// The server's credit for one move: half the round trip, at most 250 ms, and at most 5 % of the start time in one
    /// game. `used` is what the side already got.
    public static func lagCredit(roundTrip: Double, used: Milliseconds, initial: Milliseconds) -> Milliseconds {
        max(0, min(Milliseconds((roundTrip / 2).rounded(.down)), 250, initial / 20 - used))
    }

    /// Time spent on each move, from the mover's clock after each ply.
    public static func spent(
        after clocks: [Milliseconds], initial: Milliseconds, increment: Milliseconds
    ) -> [Milliseconds] {
        clocks.indices.map { i in
            i >= 2 ? max(0, clocks[i - 2] - clocks[i] + increment) : max(0, initial - clocks[i])
        }
    }
}

/// How clocks look.
public enum ClockText {
    /// Below this the clock shows tenths.
    public static let lowTime: Milliseconds = 10_000
    public static let amber: Milliseconds = 60_000
    public static let red: Milliseconds = 20_000

    /// "4:58", "0:09.6" under ten seconds, "1:02:05" from an hour, "0:00" when over.
    public static func clock(_ milliseconds: Milliseconds) -> String {
        guard milliseconds > 0 else { return "0:00" }
        if milliseconds < lowTime {
            let tenths = milliseconds / 100
            return "0:0\(tenths / 10).\(tenths % 10)"
        }
        let seconds = milliseconds / 1000
        let (hours, minutes) = (seconds / 3600, seconds % 3600 / 60)
        return hours > 0
            ? "\(hours):\(twoDigits(minutes)):\(twoDigits(seconds % 60))" : "\(minutes):\(twoDigits(seconds % 60))"
    }

    /// "0:30" for study, first move, reconnect and rematch: whole seconds, rounded up.
    public static func countdown(_ milliseconds: Milliseconds) -> String {
        let seconds = milliseconds > 0 ? (milliseconds + 999) / 1000 : 0
        return "\(seconds / 60):\(twoDigits(seconds % 60))"
    }

    public enum Tone: Hashable, Sendable {
        case normal
        /// A minute or less, running.
        case amber
        /// 20 seconds or less, running.
        case red
        /// Stopped at zero.
        case zero
    }

    public static func tone(_ milliseconds: Milliseconds, running: Bool) -> Tone {
        guard running else { return milliseconds <= 0 ? .zero : .normal }
        return milliseconds <= red ? .red : milliseconds <= amber ? .amber : .normal
    }

    public static func isLow(_ milliseconds: Milliseconds) -> Bool { milliseconds < lowTime }

    static func twoDigits(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
}
