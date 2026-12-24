import RCData
import RCDesign
import SwiftUI

/// The game screen: online, against the bot, as a spectator, finished (docs/native/analysis/03, 04).
///
/// Routes: .game.
public enum GameFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
