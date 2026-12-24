import Foundation

/// Every sound of the app. The raw values are those of `RCSound` in RCDesign.
public enum SoundCue: String, CaseIterable, Sendable {
    case move, capture, castle, check, promote, premove, illegal, gameStart, gameEnd, notify, tenSeconds
}

/// Plays sounds with the person's volume and switches applied. Silent mode of the device always wins.
@MainActor
public protocol SoundPlaying: AnyObject, Sendable {
    /// Loads the files, so that the first move is not late.
    func prepare()
    /// `gain` 0 to 1 on top of the volume; the opponent's moves use 0.7.
    func play(_ cue: SoundCue, gain: Double)
}

extension SoundPlaying {
    public func play(_ cue: SoundCue) { play(cue, gain: 1) }
}

/// Every haptic of the app. The raw values are those of `RCHaptic` in RCDesign.
public enum HapticCue: String, CaseIterable, Sendable {
    case select, moveLanded, capture, check, illegalMove, premove, lowTime, gameWon, gameDrawn, gameLost, answerCorrect,
        answerWrong, offerReceived, valueStep, arrowStart, achievement
}

@MainActor
public protocol HapticsPlaying: AnyObject, Sendable {
    func play(_ cue: HapticCue)
}
