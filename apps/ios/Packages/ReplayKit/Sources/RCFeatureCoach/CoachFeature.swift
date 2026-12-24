import RCData
import RCDesign
import SwiftUI

/// The coach conversation (docs/native/analysis/08).
///
/// Routes: .coach.
public enum CoachFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
