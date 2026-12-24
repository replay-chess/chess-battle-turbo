import RCData
import SwiftUI
import Testing

@testable import RCFeaturePlay

@MainActor
@Suite("Play feature")
struct PlayFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.play()
        #expect(route.traits.feature == .play)
        _ = PlayFeature.screen(for: route)
    }
}
