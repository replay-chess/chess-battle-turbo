import RCData
import SwiftUI
import Testing

@testable import RCFeatureTrain

@MainActor
@Suite("Train feature")
struct TrainFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.train
        #expect(route.traits.feature == .train)
        _ = TrainFeature.screen(for: route)
    }
}
