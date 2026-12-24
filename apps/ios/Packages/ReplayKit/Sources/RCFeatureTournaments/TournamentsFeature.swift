import RCData
import RCDesign
import SwiftUI

/// Tournaments: list, lobby, arena, join and results (docs/native/analysis/10).
///
/// Routes: .tournaments, .tournament, .tournamentJoin, .tournamentInvite, .tournamentResults.
public enum TournamentsFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
