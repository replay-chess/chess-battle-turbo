import RCData
import RCDesign
import SwiftUI

/// `.blockedPlayers`: who the person blocked, and the way back (compliance U3).
struct BlockedPlayersScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @State private var list: [BlockedPlayer]?
    @State private var cursor: String?
    @State private var isLoadingMore = false
    @State private var failed = false
    @State private var busy: Set<String> = []

    var body: some View {
        SettingsPage(spacing: RCSpacing.s12) {
            Text(verbatim: "Players you block can't challenge you, and you don't meet them in Quick Play. They aren't told.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            if let list {
                if list.isEmpty {
                    RCEmptyState("Nobody Is Blocked", message: "To block somebody, open their profile and choose Block from the menu.", icon: .security, style: .card)
                } else {
                    RCStack {
                        ForEach(list, id: \.self) { row($0) }
                        if cursor != nil {
                            RCButton("Show More", kind: .text, isLoading: isLoadingMore, loadingTitle: "Loading…") { Task { await more() } }
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
            } else if failed {
                RCErrorState("Couldn't Load Your Blocked Players", message: "Check your connection and try again.", style: .card) { await load() }
            } else {
                RCSkeletonGroup { VStack { ForEach(0..<4, id: \.self) { _ in RCSkeletonRow() } } }
            }
        }
        .topBarTitle("Blocked Players")
        .refreshable { await load() }
        .task { await load() }
    }

    private func row(_ player: BlockedPlayer) -> some View {
        HStack(spacing: RCSpacing.s12) {
            RCAvatarView(player.displayName, seed: player.username ?? player.displayName, url: player.avatarUrl.flatMap(URL.init(string:)), size: RCSize.avatarM)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: player.displayName).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                Text(verbatim: "Blocked \(player.blockedAt.formatted(.dateTime.day().month(.abbreviated).year().locale(Locale(identifier: "en_GB"))))")
                    .rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            // Without a name there is nothing to unblock by: the account is gone.
            if let name = player.username {
                RCButton("Unblock", kind: .secondary, size: .small, isLoading: busy.contains(name), loadingTitle: "Unblocking…") { Task { await unblock(player, name) } }
                    .accessibilityLabel("Unblock \(player.displayName)")
            }
        }
        .padding(.vertical, RCSpacing.sheetGap)
    }

    private func load() async {
        do {
            let page = try await services.api.send(.blockedPlayers().reloading())
            list = page.value
            cursor = page.nextCursor
            failed = false
        } catch {
            if error.code != .cancelled { failed = list == nil }
        }
    }

    private func more() async {
        guard let cursor, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        guard let page = try? await services.api.send(.blockedPlayers(cursor: cursor)) else {
            toasts?.show("Couldn't load more. Try again.", kind: .error)
            return
        }
        list = (list ?? []) + page.value
        self.cursor = page.nextCursor
    }

    private func unblock(_ player: BlockedPlayer, _ name: String) async {
        guard busy.insert(name).inserted else { return }
        defer { busy.remove(name) }
        do {
            _ = try await services.api.value(.unblock(name))
            let index = list?.firstIndex(of: player) ?? 0
            withAnimation { list?.removeAll { $0 == player } }
            toasts?.show(.undo("\(player.displayName) unblocked") {
                Task {
                    guard (try? await services.api.value(.block(name))) != nil else {
                        toasts?.show("Couldn't update the block. Try again.", kind: .error)
                        return
                    }
                    withAnimation { list?.insert(player, at: min(index, list?.count ?? 0)) }
                }
            })
        } catch {
            toasts?.show("Couldn't unblock \(player.displayName). Try again.", kind: .error)
        }
    }
}
