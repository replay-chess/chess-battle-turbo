import RCData
import RCDesign
import SwiftUI

/// The coach conversation (docs/native/analysis/08).
///
/// Routes: .coach.
public enum CoachFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View { CoachRoutes(route: route) }
}

private struct CoachRoutes: View {
    let route: AppRoute
    @Environment(\.services) private var services

    var body: some View {
        switch route {
        case .coach(let link): CoachScreen(link, services: services)
        default: UnbuiltScreen(route.name)
        }
    }
}
