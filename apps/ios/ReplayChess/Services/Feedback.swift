import RCData
import RCDesign

/// Sounds and haptics with the person's settings applied (`11` §3 "Sounds"). The settings are read at each play, so a switch
/// in Settings works at once.
@MainActor
final class Feedback {
    let sounds = Sounds()
    let haptics = Haptics()

    /// The preferences come with the services, and the services need these objects first.
    func follow(_ prefs: any PreferencesStoreProtocol) {
        sounds.prefs = prefs
        haptics.prefs = prefs
    }

    final class Sounds: SoundPlaying {
        fileprivate(set) var prefs: (any PreferencesStoreProtocol)?
        private let player = RCSoundPlayer()

        func prepare() { Task { await player.prepare() } }

        func play(_ cue: SoundCue, gain: Double) {
            guard let settings = prefs?.value.sound, let sound = RCSound(rawValue: cue.rawValue) else { return }
            let volume = Self.volume(of: cue, gain: gain, settings)
            guard volume > 0 else { return }
            Task { await player.play(sound, volume: volume) }
        }

        /// The web's rules (`lib/sound/engine.ts`): "Board sounds" is every cue of a game except the ten seconds alarm, which
        /// has its own switch.
        nonisolated static func volume(of cue: SoundCue, gain: Double, _ settings: SoundPreferences) -> Double {
            guard cue == .tenSeconds ? settings.lowTimeTick : settings.board else { return 0 }
            return min(max(gain, 0), 1) * Double(min(max(settings.volume, 0), 100)) / 100
        }
    }

    final class Haptics: HapticsPlaying {
        fileprivate(set) var prefs: (any PreferencesStoreProtocol)?
        private let player = RCHapticPlayer()

        func play(_ cue: HapticCue) {
            guard prefs?.value.sound.haptics == true, let haptic = RCHaptic(rawValue: cue.rawValue) else { return }
            player.play(haptic)
        }
    }
}
