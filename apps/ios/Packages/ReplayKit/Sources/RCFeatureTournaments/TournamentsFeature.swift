import RCData
import RCDesign
import SwiftUI

/// Tournaments: list, lobby, arena, join and results (docs/native/analysis/10 §8).
public enum TournamentsFeature: FeatureModule {
    @ViewBuilder
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .tournaments(let tab, let selected): TournamentListScreen(tab: tab, selected: selected)
        case .tournamentInvite(let code, let inviter): TournamentJoinScreen(entry: .invite(code: code), inviter: inviter)
        case .tournamentJoin(let slug, let code, let inviter): TournamentJoinScreen(entry: .arena(slug: slug, code: code), inviter: inviter)
        case .tournament(let slug, let view, let code): ArenaScreen(slug: slug, view: view, code: code)
        case .tournamentResults(let slug): TournamentResultsScreen(slug: slug)
        default: UnbuiltScreen(route.name)
        }
    }
}
