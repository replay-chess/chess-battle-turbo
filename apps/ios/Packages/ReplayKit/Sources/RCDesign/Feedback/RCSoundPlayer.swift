import AVFoundation

/// Plays the sounds of `RCSound`: mixed with other apps' music and silent when the phone is (`05` §11). Everything runs on
/// its own queue, because waking the audio hardware can take longer than a frame.
public actor RCSoundPlayer {
    private let queue = DispatchSerialQueue(label: "tech.playchess.sounds", qos: .userInteractive)
    public nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    /// Two players for each file, so that a fast second move does not cut the first.
    private struct Voice {
        var players: [AVAudioPlayer]
        var next = 0
    }

    private var voices: [URL: Voice] = [:]
    /// Which variant of a cue is next.
    private var turns: [RCSound: Int] = [:]
    private var isPrepared = false

    public init() {}

    /// Loads all files. Without it the first `play` does that, a few milliseconds late.
    public func prepare() {
        guard !isPrepared else { return }
        isPrepared = true
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])
        #endif
        for url in RCSound.allCases.flatMap(\.urls) {
            let players = (0..<2).compactMap { _ in try? AVAudioPlayer(contentsOf: url) }
            players.forEach { $0.prepareToPlay() }
            voices[url] = Voice(players: players)
        }
    }

    /// `volume` 0 to 1: the master volume times the cue's gain (`RCSound.opponentGain` for the opponent's moves). Variants
    /// of a cue play in turn. Returns the file that plays, nil for silence.
    @discardableResult
    public func play(_ sound: RCSound, volume: Double = 1) -> URL? {
        prepare()
        let urls = sound.urls
        guard volume > 0, !urls.isEmpty else { return nil }
        let turn = turns[sound, default: 0]
        turns[sound] = turn + 1
        let url = urls[turn % urls.count]
        guard var voice = voices[url], !voice.players.isEmpty else { return nil }
        let player = voice.players[voice.next % voice.players.count]
        voice.next += 1
        voices[url] = voice
        player.volume = Float(min(volume, 1))
        player.currentTime = 0
        return player.play() ? url : nil
    }

    var loadedFiles: Int { voices.values.filter { $0.players.count == 2 }.count }
}
