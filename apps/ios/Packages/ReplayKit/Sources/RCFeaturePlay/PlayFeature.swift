import RCData
import RCDesign
import SwiftUI

/// The Play hub, the queue, friend challenges, legend practice set-up and shared positions (docs/native/analysis/10).
///
/// Routes: .play, .queue, .challenge, .join, .legendStart, .sharedPosition.
public enum PlayFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
