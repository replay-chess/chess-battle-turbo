import RCData
import SwiftUI
import Testing

@testable import RCFeatureLearn

@MainActor
@Suite("Learn feature")
struct LearnFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.legends
        #expect(route.traits.feature == .learn)
        _ = LearnFeature.screen(for: route)
    }
}
