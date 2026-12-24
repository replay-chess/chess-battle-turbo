import RCData
import RCDesign
import SwiftUI

/// The Train tab: hub, Mistake Bank, runner, summary, Weakness Profile (docs/native/analysis/07).
///
/// Routes: .train, .mistakeBank, .trainSession, .trainSummary, .weaknessProfile, .weaknessDrill.
public enum TrainFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
