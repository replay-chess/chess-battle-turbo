import RCData
import SwiftUI
import Testing

@testable import RCFeatureAuth

@MainActor
@Suite("Auth feature")
struct AuthFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.signIn
        #expect(route.traits.feature == .auth)
        _ = AuthFeature.screen(for: route)
    }
}
