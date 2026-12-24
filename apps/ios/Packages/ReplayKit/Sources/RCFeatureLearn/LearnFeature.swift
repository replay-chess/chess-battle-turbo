import RCData
import RCDesign
import SwiftUI

/// The Learn tab: legends, positions, openings, lessons, drills, search (docs/native/analysis/09).
///
/// Routes: .legends, .legend, .legendPositions, .legendPosition, .legendsGuide, .openings, .openingsFamily, .opening, .openingsGuide, .openingDrill, .lesson, .lessonComplete, .search.
public enum LearnFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
