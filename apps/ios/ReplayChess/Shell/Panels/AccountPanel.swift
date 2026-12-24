import RCData
import RCDesign
import SwiftUI

/// Behind the avatar (`docs/native/analysis/05` §10, reference `in-account-menu`): the person, the ways to Settings and Help,
/// and sign-out. Every row that leads into the app closes the sheet first: the navigator does that.
struct AccountPanel: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.colorScheme) private var scheme
    @State private var isSigningOut = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if let user = services.session.me?.user { person(user) }
            RCRule()
            VStack(spacing: 0) {
                RCMenuRow("Settings", icon: .settings) { navigator.push(.settings()) }
                RCMenuRow("Membership", icon: .settingsMembership) { navigator.push(.membership) }
                RCMenuRow("Connected Accounts", icon: .settingsConnections) { navigator.push(.settings(.connected)) }
                RCMenuRow(scheme == .dark ? "Switch to Light Theme" : "Switch to Dark Theme", icon: .settingsAppearance, action: switchTheme)
            }
            RCRule()
            VStack(spacing: 0) {
                RCMenuRow("Help", icon: .help) { navigator.push(.help) }
                RCMenuRow("Privacy", icon: .security) { navigator.push(.legal(.privacy)) }
                RCMenuRow("Terms", icon: .moveList) { navigator.push(.legal(.terms)) }
                RCMenuRow("Analytics", icon: .showPassword) { navigator.present(.privacyChoices) }
            }
            RCRule()
            RCMenuRow(isSigningOut ? "Signing Out…" : "Sign Out", icon: .signOut, action: signOut).disabled(isSigningOut)
            Text(verbatim: "ReplayChess \(services.config.version) (\(services.config.build))")
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
    }

    private func person(_ user: MeUser) -> some View {
        RCRow(user.name, subtitle: user.ratingLabel, action: { navigator.push(.profile()) }) {
            RCAvatarView(user.name, seed: user.ref, url: user.avatarUrl.flatMap(URL.init(string:)), size: RCSize.touchTarget, look: .neutral)
                .accessibilityHidden(true)
        } trailing: {
            RCRowArrow()
        }
        .padding(.horizontal, -RCSpacing.sheetPadding)
        .accessibilityHint("Opens your profile")
        .accessibilityIdentifier("account-profile")
    }

    private func switchTheme() {
        let next: AppearancePreferences.Theme = scheme == .dark ? .light : .dark
        services.prefs.update { $0.appearance.theme = next }
    }

    /// Unsent answers and settings go out first, so it can take a few seconds.
    private func signOut() {
        isSigningOut = true
        Task { await services.session.signOut() }
    }
}
