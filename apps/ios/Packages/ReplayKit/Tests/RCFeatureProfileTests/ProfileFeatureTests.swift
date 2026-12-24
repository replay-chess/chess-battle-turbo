import RCData
import SwiftUI
import Testing

@testable import RCFeatureProfile

@MainActor
@Suite("Profile feature")
struct ProfileFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.profile()
        #expect(route.traits.feature == .profile)
        _ = ProfileFeature.screen(for: route)
    }
}
