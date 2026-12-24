import Foundation
import Observation
import RCData
import RCRealtime

/// Today's plan, kept right over midnight, the release of new cards and the events of the person's room.
@MainActor @Observable
final class HubModel {
    let today: ScreenLoad<TrainToday>
    let starter: SessionStarter
    /// The plan on the screen is yesterday's: the new one is on its way.
    private(set) var isNewDay = false
    @ObservationIgnored private let services: AppServices

    init(_ services: AppServices) {
        self.services = services
        today = ScreenLoad(services.api) { .trainToday() }
        starter = SessionStarter(services)
    }

    func refresh() async {
        await today.load(fresh: true)
        await refreshBadges()
    }

    private func refreshBadges() async {
        guard let badges = try? await services.api.value(.badges().reloading()) else { return }
        services.session.update { $0.badges = badges }
    }

    func listen() async {
        for await event in services.realtime.events(Self.events) {
            if event.name.hasPrefix("bank:") || event.name.hasPrefix("mistakes:"), let due = event.payload["bankDue"]?.intValue {
                today.edit { $0.allTraining.bank.due = due }
            }
            today.changed()
        }
    }

    static let events: Set<String> = [
        "bank:due_changed", "mistakes:added", "analysis:done", "analysis:batch", "weakness:ready", "milestone:awarded", RealtimeEvent.resync,
    ]

    /// As long as the screen is in view: a new training day, and the cards that are released at a fixed time (§4.3).
    func watchTheClock() async {
        while !Task.isCancelled {
            await tick()
            let now = services.clock.now
            var wait: TimeInterval = 60
            if let release = today.value?.nextBatch?.at, release > now { wait = min(wait, release.timeIntervalSince(now) + 0.5) }
            guard (try? await Task.sleep(for: .seconds(wait))) != nil else { return }
        }
    }

    private var released: Date?

    func tick() async {
        guard let value = today.value else { return }
        let now = services.clock.now
        if TrainingDay.key(at: now, value.prefs) > value.dayKey {
            isNewDay = true
            await today.load(fresh: true)
            isNewDay = false
        } else if let release = value.nextBatch?.at, release <= now, released != release {
            released = release
            await refresh()
        }
    }

    /// The bits that the big button and the "Opening lines" row need.
    enum Start { case plan, openings }

    func start(_ what: Start, say: (String) -> Void) async -> TrainSession? {
        let body: NewSession = what == .plan ? .daily() : .openings(source: .hub)
        let session = await starter.start(body, say: say)
        if let session, what == .plan {
            services.analytics.capture(
                "train_plan_started",
                [
                    "steps": .int(Int64(today.value?.plan.total ?? 0)), "est_min": .int(Int64(today.value?.plannedMinutes ?? 0)),
                    "resumed": .bool(session.resumeIndex > 0),
                ])
        }
        return session
    }
}
