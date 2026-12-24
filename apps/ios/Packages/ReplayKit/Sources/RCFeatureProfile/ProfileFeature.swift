import RCData
import RCDesign
import SwiftUI

/// Profiles: the member's own, other players, editing (docs/native/analysis/11).
///
/// Routes: .profile, .player, .playerRef, .profileEdit.
public enum ProfileFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
