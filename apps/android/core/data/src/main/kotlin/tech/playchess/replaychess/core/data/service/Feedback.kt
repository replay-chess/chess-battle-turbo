package tech.playchess.replaychess.core.data.service

/** Plays the sounds of the app. It reads the volume and the switches in the preferences itself. */
interface SoundPlayer {
    /** Loads the sounds, so that the first one is not late. Call it when a board appears. */
    fun prepare()

    /** [byOpponent]: a little quieter. */
    fun play(cue: SoundCue, byOpponent: Boolean = false)
}

/** One cue per move, the first that fits: check, promotion, castling, capture, move. */
enum class SoundCue {
    Move,
    Capture,
    Castle,
    Check,
    Promote,
    Premove,
    Illegal,
    GameStart,
    GameEnd,
    Notify,
    TenSeconds,
}

/** Short vibrations. They obey the switch in Settings and the system setting. Never use them in a watched game. */
interface Haptics {
    fun perform(cue: HapticCue)
}

/** When to vibrate (`05` section 9). */
enum class HapticCue {
    Select,
    MoveLanded,
    Capture,
    Check,
    IllegalMove,
    Premove,

    /** Your clock passes 10 s, once. */
    LowTime,
    GameWon,
    GameDrawn,
    GameLost,
    AnswerCorrect,
    AnswerWrong,
    OfferReceived,
    ValueStep,
    ArrowStart,
    Achievement,
}
