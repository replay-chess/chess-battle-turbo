import RCData
import RCDesign
import SwiftUI

/// Behind the "Offline" chip: what works now and what does not (reference `V3iPhoneOffline`). It closes by itself when the
/// connection is back.
struct OfflinePanel: View {
    @Environment(AppModel.self) private var app
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var saved = SavedThings()

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            PanelIcon(icon: .offline)
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text("You’re Offline").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text("These still work without a connection. What you do here is sent when you’re back online.")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            SavedRows(saved: saved) { app.navigator.open($0) }
            VStack(spacing: 0) {
                needsConnection("Find an Opponent", icon: .players)
                RCRule()
                needsConnection("Challenge a Friend", icon: .copyLink)
                RCRule()
                needsConnection("Ask the Coach", icon: .askCoach)
            }
            .background(RCColor.fill)
        }
        .task { saved = await SavedThings(services) }
        .onChange(of: app.connectivity.isOffline) { if !app.connectivity.isOffline { navigator.dismiss() } }
    }

    private func needsConnection(_ title: String, icon: RCIcon) -> some View {
        RCRow(title) {
            RCRowIcon(icon, color: RCColor.textSoft)
        } trailing: {
            Text("Needs a connection").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
        }
    }
}

/// What this device has of somebody's own things.
struct SavedThings: Equatable {
    /// Cards that are due.
    var bank: Int?
    var games: Int?

    init() {}

    @MainActor init(_ services: AppServices) async {
        guard services.session.isSignedIn else { return }
        if services.session.isMember { bank = await services.api.cached(.bank())?.value.counts.due }
        games = await services.api.cached(.myGames())?.value.count
    }
}

/// The ways to what works without the server: on the maintenance page and in the offline sheet.
struct SavedRows: View {
    let saved: SavedThings
    let open: @MainActor (AppRoute) -> Void

    var body: some View {
        RCCard(padding: .none) {
            RCStack {
                if let due = saved.bank, due > 0 {
                    RCRow("Mistake Bank", subtitle: "\(due) due, saved on this device", icon: .mistakeBank) { open(.mistakeBank()) }
                }
                RCRow("Play vs Bot", subtitle: "The engine runs on this device", icon: .tabPlay) { open(.play(PlayHubLink(tab: .bot))) }
                if let games = saved.games, games > 0 {
                    RCRow("Your Games", subtitle: "Saved on this device", icon: .tabReview) { open(.games()) }
                }
            }
        }
    }
}
