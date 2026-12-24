import RCData
import RCDesign
import SwiftUI

/// The Home tab (docs/native/analysis/07 §3).
///
/// Routes: .home.
public enum HomeFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .home: HomeScreen()
        default: UnbuiltScreen(route.name)
        }
    }
}
