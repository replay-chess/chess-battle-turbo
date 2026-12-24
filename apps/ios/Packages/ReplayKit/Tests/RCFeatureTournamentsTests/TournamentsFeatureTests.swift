import RCData
import SwiftUI
import Testing

@testable import RCFeatureTournaments

@MainActor
@Suite("Tournaments feature")
struct TournamentsFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.tournaments()
        #expect(route.traits.feature == .tournaments)
        _ = TournamentsFeature.screen(for: route)
    }
}
