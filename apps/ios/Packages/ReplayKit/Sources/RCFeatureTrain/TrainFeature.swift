import RCData
import RCDesign
import SwiftUI

/// The Train tab: hub, Mistake Bank, runner, summary, Weakness Profile (docs/native/analysis/07).
///
/// Routes: .train, .mistakeBank, .trainSession, .trainSummary, .weaknessProfile, .weaknessDrill.
public enum TrainFeature: FeatureModule {
    @ViewBuilder
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .train: MembersOnly(.hub) { HubScreen($0) }
        case .mistakeBank(let link): MembersOnly(.bank) { BankScreen($0, link) }
        case .trainSession(let link): MembersOnly(.session) { SessionScreen($0, link) }
        case .trainSummary(let ref, let graded): MembersOnly(.session) { SummaryScreen($0, ref: ref, graded: graded ?? 0) }
        case .weaknessProfile: MembersOnly(.weakness) { WeaknessScreen($0, drill: nil) }
        case .weaknessDrill(let pattern): MembersOnly(.weakness) { WeaknessScreen($0, drill: pattern) }
        default: UnbuiltScreen(route.name)
        }
    }
}
