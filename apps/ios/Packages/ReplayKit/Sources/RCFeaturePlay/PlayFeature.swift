import RCData
import RCDesign
import SwiftUI

/// Play hub, matchmaking, friend challenges, legend practice start, shared positions.
public enum PlayFeature: FeatureModule {
    @ViewBuilder
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .play(let link): PlayHubScreen(link: link)
        case .queue(let link): QueueScreen(link: link)
        case .challenge(let code): ChallengeShareScreen(code: code)
        case .join(let code): ChallengeAcceptScreen(code: code)
        case .legendStart(let slug, let entry, let color): LegendStartScreen(slug: slug, entry: entry ?? .catalogue, color: color)
        case .sharedPosition(let code): SharedPositionScreen(code: code)
        default: UnbuiltScreen(route.name)
        }
    }
}
