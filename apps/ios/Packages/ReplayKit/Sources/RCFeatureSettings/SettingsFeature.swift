import RCData
import RCDesign
import SwiftUI

/// Settings, the account sheet, help, contact and the legal pages (docs/native/analysis/11).
///
/// Routes: .account, .settings, .blockedPlayers, .privacyChoices, .help, .contact, .howWeGrade, .legal, .maintenance, .updateRequired, .lichessCallback.
public enum SettingsFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
