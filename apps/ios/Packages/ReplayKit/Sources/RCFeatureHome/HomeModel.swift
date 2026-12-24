import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// Home's data: one answer, kept up to date by the events of the person's room (07 §13).
@MainActor @Observable
final class HomeModel {
    let home: ScreenLoad<Home>
    @ObservationIgnored private let services: AppServices

    init(_ services: AppServices) {
        self.services = services
        home = ScreenLoad(services.api) { .home() }
    }

    /// Pull to refresh.
    func refresh() async {
        await home.load(fresh: true)
        guard let badges = try? await services.api.value(.badges().reloading()) else { return }
        services.session.update { $0.badges = badges }
    }

    /// Runs as long as the screen lives.
    func listen() async {
        for await event in services.realtime.events(Self.events) { received(event) }
    }

    static let events: Set<String> = [
        "bank:due_changed", "mistakes:added", "analysis:done", "analysis:batch", "analysis:progress", "import:progress",
        "import:finished", "import:failed", RealtimeEvent.resync,
    ]

    func received(_ event: RealtimeEvent) {
        let p = event.payload
        switch event.name {
        case "analysis:progress":
            // Only for the game on the card, and never backwards.
            guard let ref = p["gameRef"]?.stringValue, let done = p["gradedPlies"]?.intValue, let total = p["totalPlies"]?.intValue
            else { return }
            home.edit { home in
                guard var next = home.continue, next.kind == .analysing, next.gameRef == ref, done > next.analysis.done || next.analysis.status == .queued
                else { return }
                next.analysis.status = .running
                next.analysis.done = max(done, next.analysis.done)
                next.analysis.total = total
                home.continue = next
            }
        case "import:progress":
            guard let imported = p["imported"]?.intValue, let name = p["provider"]?.stringValue, let provider = ChessProvider(rawValue: name)
            else { return }
            guard let row = home.value?.import else { return home.changed() }
            guard row.provider == provider else { return }
            home.edit {
                $0.import?.imported = max(row.imported, imported)
                $0.import?.total = p["total"]?.intValue ?? row.total
            }
        case "import:finished", "import:failed":
            home.edit { $0.import = nil }
            home.changed()
        case "bank:due_changed", "mistakes:added":
            if let due = p["bankDue"]?.intValue { home.edit { $0.bank.due = due } }
            home.changed()
        default: home.changed()
        }
    }
}
