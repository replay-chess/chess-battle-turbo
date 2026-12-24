import RCData
import RCDesign
import SwiftUI

/// `.settings(.sounds)` (`11` §5.4).
struct SoundSettings: View {
    @Environment(\.services) private var services
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.screenActive) private var isActive
    @State private var test = SoundTest()

    var body: some View {
        let prefs = services.prefs
        let sound = prefs.value.sound
        SettingsPage {
            SettingsGroup("Volume") {
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        Text(verbatim: "Master volume").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                        Spacer(minLength: RCSpacing.s8)
                        Text(verbatim: "\(sound.volume)%").rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
                    }
                    .accessibilityHidden(true)
                    RCSlider(
                        "Master volume",
                        value: Binding { Double(sound.volume) } set: { new in prefs.update { $0.sound.volume = Int(new.rounded()) } },
                        in: 0...100, step: 5, ticks: ["Off", "50", "100"], spoken: { $0 <= 0 ? "Off" : "\(Int($0)) percent" })
                }
                .padding(.vertical, RCSpacing.s8)
                SettingsSwitch("Board sounds", note: "Moves, captures, check, game end", isOn: prefs.binding(\.sound.board))
                SettingsSwitch("Low-time tick", note: "Once a second from 0:10", isOn: prefs.binding(\.sound.lowTimeTick))
            }
            SettingsGroup("Touch") {
                SettingsSwitch("Vibration", note: "A short tap for moves, checks and mistakes", isOn: prefs.binding(\.sound.haptics))
            }
            SettingsGroup("Coach voice") {
                SettingsSwitch(
                    "Read coach lines aloud", note: "Text appears first; the voice starts after the line is verified",
                    isOn: prefs.binding(\.sound.coachVoice))
                SettingsChoice("Voice speed", options: [.slow, .normal, .fast], selection: prefs.binding(\.sound.voiceRate)) {
                    [.slow: "0.9×", .normal: "1×", .fast: "1.2×"][$0] ?? ""
                }
                SettingsRow("Never during timed games", note: "The coach stays silent while clocks run") { RCTag("Always on") }
            }
            SettingsGroup("Test", note: note) {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s8), count: textSize.isAccessibilitySize ? 1 : 2), spacing: RCSpacing.s8) {
                    ForEach(SoundTest.Kind.allCases, id: \.self) { kind in
                        RCButton(kind.title, icon: test.playing == kind ? .listen : .playMoves, kind: .secondary, fills: true) {
                            test.play(kind, services: services)
                        }
                        .disabled(!kind.canPlay(sound))
                    }
                }
                .padding(.top, RCSpacing.s4)
            }
        }
        .settingsTitle(SettingsSection.sounds.pageTitle)
        .showsPreferencesSync()
        .task { services.sounds.prepare() }
        .onChange(of: isActive) { if !isActive { test.stop() } }
        .onDisappear { test.stop() }
    }

    private var note: String {
        let volume = services.prefs.value.sound.volume
        if volume <= 0 { return "Master volume is off, so tests are silent." }
        return test.playing == nil ? "Tap a sound to hear it at your volume." : "Playing at \(volume)%."
    }
}
