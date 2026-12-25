package tech.playchess.replaychess.feedback

import android.content.Context
import android.view.View
import dagger.hilt.android.qualifiers.ApplicationContext
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic
import tech.playchess.replaychess.core.designsystem.generated.RcSound
import tech.playchess.replaychess.core.designsystem.haptic.RcHaptics
import tech.playchess.replaychess.core.designsystem.sound.RcSoundPlayer
import java.lang.ref.WeakReference
import java.util.Optional
import javax.inject.Inject
import javax.inject.Singleton

/** Vibrates through the window, so that the system's own setting counts too. Also what the board and the components use. */
@Singleton
class AppHaptics @Inject constructor(private val preferences: Optional<PreferencesStore>) : Haptics, RcHaptics {
    private var window = WeakReference<View>(null)

    /** The activity gives its content view. */
    fun attach(view: View) {
        window = WeakReference(view)
    }

    override fun perform(cue: HapticCue) = perform(cue.toDesign())

    override fun perform(haptic: RcHaptic) {
        val allowed = preferences.map { it.preferences.value.sound.haptics }.orElse(true)
        if (allowed) window.get()?.let(haptic::perform)
    }
}

/** Sounds of the design system at the volume of the preferences. */
@Singleton
class AppSounds @Inject constructor(
    @ApplicationContext context: Context,
    private val preferences: Optional<PreferencesStore>,
) : SoundPlayer {
    private val player = RcSoundPlayer(context)

    override fun prepare() = player.prepare()

    override fun play(cue: SoundCue, byOpponent: Boolean) {
        val sound = preferences.map { it.preferences.value.sound }.orElse(null)
        val allowed = when (cue) {
            SoundCue.TenSeconds -> sound?.lowTimeTick ?: true
            else -> sound?.board ?: true
        }
        if (!allowed) return
        val volume = (sound?.volume ?: DEFAULT_VOLUME) / 100f
        player.play(cue.toDesign(), if (byOpponent) volume * RcSound.OPPONENT_GAIN else volume)
    }

    private companion object {
        const val DEFAULT_VOLUME = 60
    }
}

internal fun HapticCue.toDesign(): RcHaptic = when (this) {
    HapticCue.Select -> RcHaptic.Select
    HapticCue.MoveLanded -> RcHaptic.MoveLanded
    HapticCue.Capture -> RcHaptic.Capture
    HapticCue.Check -> RcHaptic.Check
    HapticCue.IllegalMove -> RcHaptic.IllegalMove
    HapticCue.Premove -> RcHaptic.Premove
    HapticCue.LowTime -> RcHaptic.LowTime
    HapticCue.GameWon -> RcHaptic.GameWon
    HapticCue.GameDrawn -> RcHaptic.GameDrawn
    HapticCue.GameLost -> RcHaptic.GameLost
    HapticCue.AnswerCorrect -> RcHaptic.AnswerCorrect
    HapticCue.AnswerWrong -> RcHaptic.AnswerWrong
    HapticCue.OfferReceived -> RcHaptic.OfferReceived
    HapticCue.ValueStep -> RcHaptic.ValueStep
    HapticCue.ArrowStart -> RcHaptic.ArrowStart
    HapticCue.Achievement -> RcHaptic.Achievement
}

internal fun SoundCue.toDesign(): RcSound = when (this) {
    SoundCue.Move -> RcSound.Move
    SoundCue.Capture -> RcSound.Capture
    SoundCue.Castle -> RcSound.Castle
    SoundCue.Check -> RcSound.Check
    SoundCue.Promote -> RcSound.Promote
    SoundCue.Premove -> RcSound.Premove
    SoundCue.Illegal -> RcSound.Illegal
    SoundCue.GameStart -> RcSound.GameStart
    SoundCue.GameEnd -> RcSound.GameEnd
    SoundCue.Notify -> RcSound.Notify
    SoundCue.TenSeconds -> RcSound.TenSeconds
}
