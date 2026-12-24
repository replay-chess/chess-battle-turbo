import RCBoard
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The games that run now, for a spectator.
struct LiveGamesSheet: View {
    let current: String
    /// Closes the sheet, then opens something else.
    let close: (@escaping @MainActor () -> Void) -> Void
    @State private var games: [LiveGameCard]?
    @State private var problem: Problem?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    private enum Problem { case members, failed }

    var body: some View {
        Group {
            if let games {
                let others = games.filter { $0.ref != current }
                if others.isEmpty {
                    RCEmptyState(nil, message: "No live games to watch right now.", icon: .spectate, style: .card)
                } else {
                    RCStack { ForEach(others) { game in row(game) } }
                }
            } else if problem == .members {
                RCEmptyState(
                    nil, message: "Watching live games is part of the membership.", icon: .spectate, style: .card,
                    primary: .init("See Membership") {
                        let reason = services.session.me?.entitlement.paywallReason ?? .trialAvailable
                        close { navigator.showPaywall(reason) }
                    })
            } else if problem == .failed {
                RCErrorState("Couldn’t load the live games", message: "Check your connection and try again.", style: .card, art: nil) { await load() }
            } else {
                VStack(spacing: 0) { ForEach(0..<4, id: \.self) { _ in RCSkeletonRow() } }
            }
        }
        .padding(.horizontal, -RCSpacing.screenMargin)
        .task {
            // The list moves on by itself; the server wants no more than four questions a minute.
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(20))
            }
        }
    }

    private func row(_ game: LiveGameCard) -> some View {
        RCRow(
            "\(name(game.white)) vs \(name(game.black))", subtitle: "\(game.tcLabel) · move \(game.ply / 2 + 1) · \(game.spectators) watching", icon: .spectate
        ) { close { navigator.replace(.game(ref: game.ref)) } }
    }

    private func name(_ player: LiveGameCard.Player) -> String { player.rating.map { "\(player.name) \($0)" } ?? player.name }

    private func load() async {
        do {
            games = try await services.realtime.liveGames()
            problem = nil
        } catch let error as RealtimeError where error.code == "not_member" {
            problem = .members
        } catch {
            if games == nil, !Task.isCancelled { problem = .failed }
        }
    }
}
