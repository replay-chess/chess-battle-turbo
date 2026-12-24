import RCData
import RCDesign
import SwiftUI

/// Settings, help, contact and the legal pages (docs/native/analysis/11).
///
/// Routes: .settings, .blockedPlayers, .help, .contact, .howWeGrade, .legal, .lichessCallback. The app's shell draws
/// .account, .privacyChoices, .maintenance and .updateRequired.
public enum SettingsFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .settings(let section): SettingsScreen(section: section)
        // The OAuth sheet hands Lichess's answer to the page that opened it. A stray link shows that page.
        case .lichessCallback: SettingsScreen(section: .connected)
        case .blockedPlayers: BlockedPlayersScreen()
        case .help: HelpScreen()
        case .contact: ContactScreen()
        case .howWeGrade: HowWeGradeScreen()
        case .legal(let page): LegalScreen(page: page)
        default: UnbuiltScreen(route.name)
        }
    }
}
