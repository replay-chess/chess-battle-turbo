import RCData
import SwiftUI
import Testing

@testable import RCFeatureSettings

@MainActor
@Suite("Settings feature")
struct SettingsFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.settings()
        #expect(route.traits.feature == .settings)
        _ = SettingsFeature.screen(for: route)
    }
}
