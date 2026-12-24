import Foundation
import RCData
import RCRealtime

@testable import RCFeatureTournaments

/// The app's services above the recorded answers, and a navigator that writes down where a screen goes.
@MainActor
final class FixtureStage {
    let data: FixtureData
    let services: AppServices
    let navigator = Recorder()

    init(_ scenario: String = "member-default", connects: Bool = false) async throws {
        data = try FixtureData(scenario, speed: 1000)
        await data.started()
        services = AppServices(data, realtime: connects ? RealtimeConnection.fixtures(scenario, arguments: []) : nil)
    }

    var requests: [String] { data.transport.requests }

    /// Waits for something that happens in a task of the model.
    func until(_ what: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<600 {
            if what() { return true }
            try? await Task.sleep(for: .milliseconds(5))
        }
        return what()
    }

    /// The same for what the socket script does seconds later.
    func untilLong(_ what: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<5 where !(await until(what)) {}
        return what()
    }

    @MainActor
    final class Recorder: Navigator {
        private(set) var steps: [Step] = []
        enum Step: Equatable {
            case push(AppRoute), present(AppRoute), replace(AppRoute), pop, popToRoot, dismiss, tab(AppTab), paywall(PaywallReason), url(URL)
            case path(String)
        }
        var last: Step? { steps.last }
        func push(_ route: AppRoute) { steps.append(.push(route)) }
        func present(_ route: AppRoute) { steps.append(.present(route)) }
        func replace(_ route: AppRoute) { steps.append(.replace(route)) }
        func pop() { steps.append(.pop) }
        func popToRoot() { steps.append(.popToRoot) }
        func dismiss() { steps.append(.dismiss) }
        func switchTab(_ tab: AppTab) { steps.append(.tab(tab)) }
        func showPaywall(_ reason: PaywallReason, context: PaywallContext) { steps.append(.paywall(reason)) }
        func openSystemURL(_ url: URL) { steps.append(.url(url)) }
        func open(path: String) { steps.append(.path(path)) }
    }
}
