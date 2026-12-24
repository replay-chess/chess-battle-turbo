import RCData
import RCDesign
import SwiftUI

/// The paywall and the membership screen (docs/native/analysis/02 §8, §9).
///
/// Routes: .membership, .paywall.
public enum MembershipFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
