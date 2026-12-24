import RCData
import SwiftUI
import Testing

@testable import RCFeatureCoach

@MainActor
@Suite("Coach feature")
struct CoachFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.coach()
        #expect(route.traits.feature == .coach)
        _ = CoachFeature.screen(for: route)
    }
}
