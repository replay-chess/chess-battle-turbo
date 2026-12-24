import RCData
import SwiftUI
import Testing

@testable import RCFeatureGame

@MainActor
@Suite("Game feature")
struct GameFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.game(ref: "c00000000000000000000001")
        #expect(route.traits.feature == .game)
        _ = GameFeature.screen(for: route)
    }
}
