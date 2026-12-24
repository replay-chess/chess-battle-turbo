import Foundation
import RCBoard
import RCChess
import RCData
import RCRealtime

/// The words of the tournaments (`apps/web/features/tournaments/copy.ts`, docs/native/analysis/10 B.7), without its prices
/// and its browser words.
enum ArenaCopy {
    static let rules = [
        "Win 2 points, draw 1. Two wins in a row double the next.",
        "Pairing is automatic; leave any time between games.",
        "Every game gets a coach review.",
    ]
    static let studyLine = "You get 30 seconds to study before the first move."
    static let tieBreak = "Ties are broken by fewer games played, then by who joined first."
    static let fire = "Two wins in a row: the next win counts double"

    // MARK: Counts

    static func ordinal(_ n: Int) -> String {
        if (11...13).contains(n % 100) { return "\(n)th" }
        return switch n % 10 {
        case 1: "\(n)st"
        case 2: "\(n)nd"
        case 3: "\(n)rd"
        default: "\(n)th"
        }
    }

    static func players(_ n: Int) -> String { "\(n) \(n == 1 ? "player" : "players")" }
    static func games(_ n: Int) -> String { "\(n) \(n == 1 ? "game" : "games")" }

    static func places(_ players: Int, cap: Int?) -> String {
        guard let cap else { return Self.players(players) }
        let left = max(0, cap - players)
        return "\(players) of \(cap) players · \(left == 0 ? "no places left" : "\(left) \(left == 1 ? "place" : "places") left")"
    }

    static func playersHeading(_ players: Int, cap: Int?) -> String { cap.map { "Players · \(players) of \($0)" } ?? "Players · \(players)" }
    static func standingsHeading(_ players: Int, isFinal: Bool) -> String { "\(isFinal ? "Final standings" : "Standings") · \(Self.players(players))" }
    static func seed(_ seed: Int?, of count: Int) -> String { seed.map { "You’re in · seed \($0) of \(count)" } ?? "You’re in" }

    /// "3rd · 14 pts · 6 games"
    static func mine(_ row: StandingRow?) -> String {
        guard let row else { return "0 pts · 0 games" }
        return "\(ordinal(row.rank)) · \(row.score) pts · \(games(row.games))"
    }

    static func spectating(_ card: TournamentCard) -> String { "\(players(card.players)) · \(games(card.liveGames)) live" }

    static func streak(_ row: StandingRow?) -> String {
        guard let row, row.streak > 0 || row.fire else { return "Win 2, draw 1. Two wins in a row double the next." }
        return row.fire || row.streak >= 2
            ? "You’re on a streak: your next win counts double."
            : "Win 2, draw 1. You’re on a win, so another makes it 2× next game."
    }

    // MARK: Arena

    static func format(_ minutes: Int) -> String { "Arena · \(minutes) min" }
    static func scoring(_ s: TournamentScoring) -> String { "Win \(s.win) · draw \(s.draw)" }

    static func sideToMove(_ p: TournamentPosition) -> String { "\(p.sideToMove == .white ? "White" : "Black") to move" }
    static func caption(_ p: TournamentPosition) -> String { "\(p.label) · \(sideToMove(p))" }
    static func boardLabel(_ p: TournamentPosition) -> String { "\(p.label). \(sideToMove(p))." }

    static func pill(_ phase: TournamentPhase) -> String {
        switch phase {
        case .upcoming, .unknown: "Upcoming"
        case .lobby: "Lobby"
        case .live, .finishing: "Live"
        case .finished: "Finished"
        case .cancelled: "Cancelled"
        }
    }

    // MARK: Time

    /// "19:30" on this device's clock and calendar. The app's words are English, its times are 24 hours like on the web.
    static func time(_ date: Date, zone: TimeZone = .current) -> String { format(date, "HH:mm", zone) }
    static func day(_ date: Date, zone: TimeZone = .current) -> String { format(date, "d MMM", zone) }

    /// "Today 19:30", "Tomorrow 19:30", "Fri 26 Dec · 19:30"
    static func start(_ date: Date, now: Date, zone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        if calendar.isDate(date, inSameDayAs: now) { return "Today \(time(date, zone: zone))" }
        if let next = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: next) {
            return "Tomorrow \(time(date, zone: zone))"
        }
        return "\(format(date, "EEE d MMM", zone)) · \(time(date, zone: zone))"
    }

    static func when(_ card: TournamentCard, now: Date, zone: TimeZone = .current) -> String {
        switch card.phase(at: now) {
        case .live, .finishing: card.endsAt.map { "Ends \(time($0, zone: zone))" } ?? "Live now"
        case .finished: "Finished \(day(card.finishedAt ?? card.endsAt ?? card.startsAt, zone: zone))"
        case .cancelled: "Cancelled"
        case .upcoming, .lobby, .unknown: start(card.startsAt, now: now, zone: zone)
        }
    }

    /// "2h 05m", "4:12", "3 days", "Started"
    static func startsIn(_ milliseconds: Milliseconds) -> String {
        guard milliseconds > 0 else { return "Started" }
        let seconds = (milliseconds + 999) / 1000
        let hours = seconds / 3600
        if hours >= 48 { return "\(hours / 24) days" }
        if hours > 0 { return "\(hours)h " + String(format: "%02dm", seconds % 3600 / 60) }
        return ClockText.countdown(milliseconds)
    }

    /// The same for the large clock of the lobby: "2:05:09".
    static func countdown(_ milliseconds: Milliseconds) -> String {
        let seconds = (max(0, milliseconds) + 999) / 1000
        if seconds >= 48 * 3600 { return "\(seconds / 86_400) days" }
        if seconds >= 3600 { return String(format: "%d:%02d:%02d", seconds / 3600, seconds % 3600 / 60, seconds % 60) }
        return ClockText.countdown(max(0, milliseconds))
    }

    /// "18 minutes, 42 seconds", for VoiceOver.
    static func spoken(_ milliseconds: Milliseconds) -> String {
        Duration.seconds((max(0, milliseconds) + 999) / 1000)
            .formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide, maximumUnitCount: 2))
    }

    private static func format(_ date: Date, _ pattern: String, _ zone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = zone
        f.dateFormat = pattern
        return f.string(from: date)
    }

    // MARK: Trouble

    static let paused = "Arena pairing is paused for maintenance. Games in progress continue."
    static let joinPaused = "Joining is paused for maintenance. Try again in a few minutes."
    static func full(_ cap: Int?) -> String { cap.map { "All \($0) places are taken." } ?? "All places are taken." }

    static func cancelled(_ reason: String?) -> String {
        reason == "not_enough_players" ? "Not enough players joined, so it didn’t start." : "It won’t take place."
    }

    /// Why the arena did not start.
    static func startFailed(_ error: APIError) -> String {
        switch error.reason ?? error.code.rawValue {
        case "not_host": "Only the host can start this tournament."
        case "not_enough_players": "At least 2 players must join before you start."
        case "already_started": "The arena has already started."
        case "maintenance": "Starting is paused for maintenance. Try again in a few minutes."
        default: error.isConnectivity ? "You’re offline. The arena has not started." : "The arena didn’t start. Try again."
        }
    }

    static func leaveFailed(_ error: APIError) -> String {
        error.reason == "already_started"
            ? "The arena has started. You can stop searching, but your score stays."
            : error.isConnectivity ? "You’re offline. You still have your place." : "That didn’t work. You still have your place; try again."
    }

    // MARK: Pairing

    static func searching(_ rating: Int?, _ elapsed: Milliseconds) -> String {
        let time = ClockText.countdown(elapsed / 1000 * 1000)
        return rating.map { "Finding an opponent near \($0) · \(time)" } ?? "Finding an opponent · \(time)"
    }

    static let searchingSlow = "Few players are searching. Keep waiting or come back later."
    static let resuming = "Reconnecting… your search resumes"

    static func searchEnded(_ banner: ArenaEntry.Banner, score: Int?) -> String {
        switch banner {
        case .ended: score.map { "The arena has closed. Your final score: \($0)." } ?? "The arena has closed."
        case .moved: "You started another search, so this one stopped."
        case .removed: "You can’t search in this arena right now."
        case .left: "Your search stopped when you left the app."
        }
    }

    static func findFailed(_ code: AckCode) -> String {
        switch code {
        case .rateLimited: "You searched a moment ago. Try again in a few seconds."
        case .alreadyInGame: "You have a game in progress. Finish it first."
        case .maintenance, .draining: paused
        case .notParticipant: "Join the arena first."
        default: "Couldn’t start the search. Try again."
        }
    }

    static let endingSoon = "Under 2 minutes left. Games that start now still count; the arena closes when they finish."
    static let closed = "Arena closed. Games in progress still count."
    static let notConnected = "Reconnecting to the arena. Try Find Match again in a moment."

    /// Why a join did not work.
    static func joinFailed(_ error: APIError, cap: Int?) -> String {
        switch error.reason ?? error.code.rawValue {
        case "tournament_full": return "The last place was just taken. \(full(cap))"
        case "registration_closed": return "Late entries are over."
        case "invite_required", "not_found": return "This arena is by invitation. Open the invite link you were sent."
        case "maintenance": return joinPaused
        default: break
        }
        if error.isConnectivity { return "You’re offline. Your place is not reserved yet." }
        if error.status == 429 { return "Too many tries. Wait a moment and join again." }
        return "Couldn’t join. Your place is not reserved yet; try again."
    }
}
