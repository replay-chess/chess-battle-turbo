import RCData
import RCDesign
import SwiftUI

/// The Learn tab: legends, positions, openings, lessons, drills, search (docs/native/analysis/09).
///
/// Routes: .legends, .legend, .legendPositions, .legendPosition, .legendsGuide, .openings, .openingsFamily, .opening,
/// .openingsGuide, .openingDrill, .lesson, .lessonComplete, .search.
public enum LearnFeature: FeatureModule {
    @ViewBuilder
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .legends: LearnHome()
        case .legend(let slug): LegendScreen(slug: slug)
        case .legendPositions: PositionsRoute()
        case .legendPosition(let slug): PositionScreen(slug: slug)
        case .openings: OpeningsSection()
        case .openingsFamily(let letter): OpeningsSection(family: EcoFamily(letter))
        case .opening(let slug): OpeningScreen(slug: slug)
        case .openingDrill(let slug): DrillScreen(slug: slug)
        default: UnbuiltScreen(route.name)
        }
    }
}
