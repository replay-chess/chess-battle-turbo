import RCData
import RCDesign
import SwiftUI

/// The game screen: online, against the engine, a legend's position, as a spectator, finished (docs/native/analysis/03, 04).
///
/// Routes: .game.
public enum GameFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .game(let ref): GameScreen(ref: ref).id(ref)
        default: UnbuiltScreen(route.name)
        }
    }

    /// Ends of computer games that the server has not heard of yet go out when the app starts.
    public static func launch(_ services: AppServices) {
        Task { await BotGames.of(services)?.outbox.flush() }
    }
}
