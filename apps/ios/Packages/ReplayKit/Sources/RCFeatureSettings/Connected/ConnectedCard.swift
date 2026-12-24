import Foundation
import RCData
import RCDesign

/// What a card of Connected accounts says (`11` §6, `apps/web/components/accounts/model.ts` and `copy.ts`).
struct ConnectedCard: Equatable {
    enum Phase: Equatable { case linked, syncing, failed, limited, skipped, closed, gone, waiting }

    var phase: Phase
    var username: String
    /// "BLITZ 1032 · RAPID 1184"
    var ratings: String?
    var line: String
    var progress: Progress?
    var notice: String?
    var importedCount: Int

    struct Progress: Equatable {
        var label: String
        /// Nil while the number of games is unknown.
        var share: Double?
    }

    init(_ account: LinkedAccount, now: Date, isStarting: Bool = false, isNew: Bool = false) {
        let phase = Self.phase(of: account, now: now, isStarting: isStarting)
        self.phase = phase
        username = account.username
        ratings = Self.ratings(account.ratings)
        importedCount = account.importedCount
        let name = account.provider.title
        let count = Self.games(account.importedCount)

        line = switch phase {
        case .syncing: "Importing your latest games…"
        case .failed:
            (account.lastError?.at ?? account.lastSyncAt).map { "Last sync failed \(Self.ago($0, now: now))" } ?? "Last sync failed"
        case .waiting: "Not synced yet"
        default:
            if isNew { "Linked just now · \(count)" }
            else if let at = account.lastSyncOkAt { "Last sync \(Self.ago(at, now: now)) · \(count)" }
            else { account.importedCount > 0 ? "Not synced yet · \(count)" : "Not synced yet" }
        }

        if phase == .syncing {
            let run = account.run.flatMap { $0.status.isActive ? $0 : nil }
            progress = Progress(
                label: "Importing \(Self.number(run?.imported ?? 0)) / \(run?.total.map(Self.number) ?? "…")",
                share: run.flatMap { run in run.total.map { $0 > 0 ? min(1, Double(run.imported) / Double($0)) : 0 } })
        }

        let safe = "Your \(Self.number(account.importedCount)) imported \(account.importedCount == 1 ? "game is" : "games are") safe"
        notice = switch phase {
        case .linked, .syncing: nil
        case .failed: "\(name) didn’t respond. \(safe)\(account.lastSyncOkAt.map { "; the last good sync was \(Self.ago($0, now: now))." } ?? ".")"
        case .limited: nil
        case .skipped: account.run.map(Self.skipped)
        case .closed: "This \(name) account was closed, so new games can't be imported. \(safe)."
        case .gone: "We couldn't find \(account.username) on \(name). If you renamed your account, link it again."
        case .waiting: "Importing starts when your trial begins."
        }
    }

    var tag: (title: String, tone: RCTone) {
        switch phase {
        case .linked: ("Linked", .good)
        case .skipped: ("Linked", .warn)
        case .syncing: ("Syncing", .warn)
        case .failed, .gone: ("Sync failed", .bad)
        case .limited: ("Paused", .warn)
        case .closed: ("Closed", .bad)
        case .waiting: ("Waiting", .warn)
        }
    }

    var offersSync: Bool { ![.waiting, .closed, .gone].contains(phase) }
    var canSync: Bool { offersSync && phase != .syncing && phase != .limited }

    private static func phase(of account: LinkedAccount, now: Date, isStarting: Bool) -> Phase {
        switch account.status {
        case .waitingForMembership: return .waiting
        case .error: return account.lastError?.code == .closed ? .closed : account.lastError?.code == .notFound ? .gone : .failed
        case .rateLimited where (account.nextAllowedSyncAt ?? .distantPast) > now: return .limited
        case .syncing, .queued: return .syncing
        default: break
        }
        if isStarting || account.run?.status.isActive == true { return .syncing }
        // What a run left out is told for a day.
        if let run = account.run, run.status == .done, run.skipped > 0, let end = run.finishedAt, now.timeIntervalSince(end) < 86_400 {
            return .skipped
        }
        return .linked
    }

    // MARK: - Words

    static func number(_ value: Int) -> String { max(0, value).formatted(.number.locale(Locale(identifier: "en_US"))) }
    static func games(_ count: Int) -> String { count == 1 ? "1 game imported" : "\(number(count)) games imported" }

    static func skipped(_ run: ImportRun) -> String {
        let older = max(0, run.seen - run.imported - run.skipped)
        var text = "We imported \(number(run.imported)) of \(number(run.seen)) games. "
        text += "\(number(run.skipped)) \(run.skipped == 1 ? "was" : "were") skipped: variants, unrated or unfinished games."
        if older > 0 { text += " \(number(older)) older \(older == 1 ? "game is" : "games are") past the import limit." }
        return text
    }

    /// The two pools with the most games, in the order of the pools.
    static func ratings(_ ratings: AccountRatings) -> String? {
        let order: [TimeClass] = [.bullet, .blitz, .rapid, .classical, .daily]
        let played = order.compactMap { pool in ratings[pool].map { (pool, $0) } }
        guard !played.isEmpty else { return nil }
        let top = Set(played.sorted { $0.1.games > $1.1.games }.prefix(2).map(\.0))
        return played.filter { top.contains($0.0) }.map { "\($0.0.rawValue.uppercased()) \($0.1.rating)" }.joined(separator: " · ")
    }

    /// "just now", "2 hours ago", "yesterday", "on Oct 3"
    static func ago(_ date: Date, now: Date) -> String {
        let minutes = Int(max(0, now.timeIntervalSince(date)) / 60)
        if minutes < 1 { return "just now" }
        if minutes < 60 { return minutes == 1 ? "1 minute ago" : "\(minutes) minutes ago" }
        let hours = minutes / 60
        if hours < 24 { return hours == 1 ? "1 hour ago" : "\(hours) hours ago" }
        let days = hours / 24
        if days == 1 { return "yesterday" }
        if days < 30 { return "\(days) days ago" }
        return "on \(date.formatted(.dateTime.month(.abbreviated).day().locale(Locale(identifier: "en_US"))))"
    }

    /// 90 → "1:30"
    static func clock(_ seconds: TimeInterval) -> String {
        let total = Int(max(0, seconds).rounded(.up))
        return "\(total / 60):\(String(format: "%02d", total % 60))"
    }
}

extension ChessProvider {
    var title: String {
        switch self {
        case .chesscom: "Chess.com"
        case .lichess: "Lichess"
        case .unknown: "Chess site"
        }
    }
}

extension MeImport.Status {
    var isActive: Bool { self == .queued || self == .running }
}
