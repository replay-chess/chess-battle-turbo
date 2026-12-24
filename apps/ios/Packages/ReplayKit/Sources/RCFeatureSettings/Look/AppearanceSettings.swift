import RCData
import RCDesign
import SwiftUI

/// `.settings(.appearance)` (`11` §5.5).
struct AppearanceSettings: View {
    @Environment(\.services) private var services
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let prefs = services.prefs
        let theme = prefs.value.appearance.theme
        SettingsPage {
            SettingsGroup("Theme") {
                VStack(spacing: RCSpacing.s8) {
                    ForEach(AppearancePreferences.Theme.allCases, id: \.self) { option in
                        RCRadioRow(option.title, note: note(option, chosen: theme), isOn: option == theme) {
                            prefs.update { $0.appearance.theme = option }
                        } trailing: {
                            ThemeSwatch(theme: option)
                        }
                    }
                }
                .padding(.top, RCSpacing.s4)
            }
            SettingsGroup("Comfort") {
                SettingsSwitch(
                    "Dim the board in dark mode", note: "Squares at about 85% so the board does not glare",
                    isOn: prefs.binding(\.appearance.dimBoardInDark))
                SettingsChoice(
                    "Motion", note: "Reduce turns off slides, pulses and shakes. Reduce Motion of your device always counts.",
                    options: AppearancePreferences.Motion.allCases, selection: prefs.binding(\.appearance.motion)
                ) { [.system: "Match system", .reduce: "Reduce", .full: "Full"][$0] ?? "" }
                SettingsRow("Text size", note: "Follows the text size of your device") { RCTag("Device") }
            }
        }
        .settingsTitle(SettingsSection.appearance.pageTitle)
        .showsPreferencesSync()
    }

    private func note(_ option: AppearancePreferences.Theme, chosen: AppearancePreferences.Theme) -> String {
        switch option {
        case .light: "Warm paper background, dark-brown accent."
        case .dark: "Pure black background, white accent. The board dims to about 85%."
        case .system: chosen == .system ? "Follows your device. Right now that is \(scheme == .dark ? "dark" : "light")." : "Follows your device."
        }
    }
}

/// The ground of a theme with a corner in its accent.
private struct ThemeSwatch: View {
    let theme: AppearancePreferences.Theme

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            switch theme {
            case .light: ground(.light)
            case .dark: ground(.dark)
            case .system:
                ground(.dark)
                Path { path in
                    path.addLines([.zero, CGPoint(x: Self.side, y: 0), CGPoint(x: 0, y: Self.side)])
                }
                .fill(RCColor.bg).environment(\.colorScheme, .light)
            }
            RCColor.accent.environment(\.colorScheme, theme == .light ? .light : .dark)
                .frame(width: RCSpacing.s12, height: RCSpacing.s12).padding(RCSpacing.s4)
        }
        .frame(width: Self.side, height: Self.side)
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
        .accessibilityHidden(true)
    }

    private func ground(_ scheme: ColorScheme) -> some View { RCColor.bg.environment(\.colorScheme, scheme) }
    private static let side: CGFloat = 40
}
