import RCData
import SwiftUI
import Testing

@testable import RCFeatureHome

@MainActor
@Suite("Home feature")
struct HomeFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.home
        #expect(route.traits.feature == .home)
        _ = HomeFeature.screen(for: route)
    }
}
