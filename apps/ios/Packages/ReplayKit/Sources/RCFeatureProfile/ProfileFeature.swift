import RCData
import RCDesign
import SwiftUI

/// Profiles: the person's own, other players, editing, and the report sheet of every feature (docs/native/analysis/11 §10).
///
/// Routes: .profile, .player, .playerRef, .profileEdit, .report.
public enum ProfileFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .profile(let tab): ProfileScreen(who: .me, tab: tab ?? .overview)
        case .player(let username, let tab): ProfileScreen(who: .username(username), tab: tab ?? .overview)
        case .playerRef(let ref): ProfileScreen(who: .ref(ref), tab: .overview)
        case .profileEdit: EditProfileScreen()
        case .report(let target): ReportSheet(target: target)
        default: UnbuiltScreen(route.name)
        }
    }
}
