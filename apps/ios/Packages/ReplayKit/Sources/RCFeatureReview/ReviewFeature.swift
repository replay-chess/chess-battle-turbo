import RCData
import RCDesign
import SwiftUI

/// My Games, the review, share, legend comparison and Practice (docs/native/analysis/08).
///
/// Routes: .games, .review, .reviewComplete, .reviewShare, .legendCompare, .practice, .sharedReview.
public enum ReviewFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View { ReviewRoutes(route: route) }
}

/// The screens make their models from the services, so they are made where the environment is known.
private struct ReviewRoutes: View {
    let route: AppRoute
    @Environment(\.services) private var services

    var body: some View {
        switch route {
        case .games(let filter): ArchiveScreen(filter: filter, services: services)
        case .review(let link): ReviewScreen(link, services: services)
        case .reviewComplete(let ref): CompleteScreen(ref: ref, services: services)
        case .reviewShare(let ref): ShareReviewScreen(ref: ref, services: services)
        case .legendCompare(let ref, let tab, let ply): CompareScreen(ref: ref, tab: tab, ply: ply, services: services)
        case .practice(let start): PracticeScreen(start, services: services)
        case .sharedReview(let code): SharedReviewScreen(code: code, services: services)
        default: UnbuiltScreen(route.name)
        }
    }
}
