import RCData
import SwiftUI
import Testing

@testable import RCFeatureReview

@MainActor
@Suite("Review feature")
struct ReviewFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.games()
        #expect(route.traits.feature == .review)
        _ = ReviewFeature.screen(for: route)
    }
}
