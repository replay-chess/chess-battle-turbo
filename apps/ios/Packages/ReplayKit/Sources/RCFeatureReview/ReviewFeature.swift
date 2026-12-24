import RCData
import RCDesign
import SwiftUI

/// My Games, the review, share, legend comparison and Practice (docs/native/analysis/08).
///
/// Routes: .games, .review, .reviewComplete, .reviewShare, .legendCompare, .practice.
public enum ReviewFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
