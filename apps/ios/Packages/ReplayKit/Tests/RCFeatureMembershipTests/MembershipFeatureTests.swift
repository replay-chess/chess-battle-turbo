import RCData
import SwiftUI
import Testing

@testable import RCFeatureMembership

@MainActor
@Suite("Membership feature")
struct MembershipFeatureTests {
    @Test("the shell finds this module for its routes")
    func ownsItsRoutes() {
        let route = AppRoute.membership
        #expect(route.traits.feature == .membership)
        _ = MembershipFeature.screen(for: route)
    }
}
