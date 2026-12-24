import RCData
import RCDesign
import SwiftUI

/// Nobody has this name: say so, and offer the closest ones.
struct PlayerNotFound: View {
    let who: ProfileModel.Who

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var query = ""
    @State private var found: [PlayerCard]?
    @State private var failed = false

    private var missing: String { if case .username(let name) = who { name } else { "" } }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: missing.isEmpty ? "This Player Is Gone" : "No Player Called \(missing)").rcTextStyle(RCType.heading)
                .foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            Text(verbatim: "Check the spelling, or search for the player. Usernames are not case-sensitive.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            RCSearchField("Search players", text: $query)
            results
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.top, RCSpacing.s16)
        .onAppear { if query.isEmpty { query = ProfileText.suggestion(for: missing) } }
        .task(id: query) { await search() }
    }

    @ViewBuilder private var results: some View {
        if let found {
            ForEach(found) { player in
                Button { navigator.replace(.player(username: player.username)) } label: { row(player) }.buttonStyle(.plain)
                RCRule(RCColor.borderSubtle)
            }
            if found.isEmpty { Text(verbatim: "No players match.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft) }
        } else if failed {
            PartError(text: "The search didn't work.") { await search() }
        }
    }

    private func row(_ player: PlayerCard) -> some View {
        HStack(spacing: RCSpacing.s12) {
            RCAvatarView(player.displayName, seed: player.username, url: player.avatarUrl.flatMap(URL.init(string:)), size: RCSize.avatarM)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: player.displayName).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                if player.displayName != player.username {
                    Text(verbatim: "@\(player.username)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let headline = player.headline { Text(verbatim: "\(headline.rating)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft) }
        }
        .frame(minHeight: RCSize.rowSettings)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private func search() async {
        let text = query.trimmingCharacters(in: CharacterSet(charactersIn: "@ "))
        guard text.count >= 2 else {
            found = nil
            failed = false
            return
        }
        // Waits for the next letter.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        do {
            found = try await services.api.value(.searchPlayers(text, signedIn: services.session.me != nil)).items
            failed = false
        } catch {
            if error.code != .cancelled {
                found = nil
                failed = true
            }
        }
    }
}
