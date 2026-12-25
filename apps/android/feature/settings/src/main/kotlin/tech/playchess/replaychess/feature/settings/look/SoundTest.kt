package tech.playchess.replaychess.feature.settings.look

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.SoundPreferences
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import java.util.Locale

/** The sounds that Settings, Sounds plays. */
internal enum class TestSound(val title: String, val cue: SoundCue?) {
    Move("Move", SoundCue.Move),
    Capture("Capture", SoundCue.Capture),
    Check("Check", SoundCue.Check),
    LowTime("Low-time tick", SoundCue.TenSeconds),
    GameEnd("Game end", SoundCue.GameEnd),
    Voice("Coach voice", null),
    ;

    /** A sound that is switched off cannot be tested, so its button is off too. */
    fun canPlay(sound: SoundPreferences): Boolean = sound.volume > 0 && when (this) {
        Move, Capture, Check, GameEnd -> sound.board
        LowTime -> sound.lowTimeTick
        Voice -> true
    }
}

/** One sound at a time, with the volume and the voice of the moment. */
internal class SoundTest(context: Context, private val sounds: SoundPlayer, private val scope: CoroutineScope) {
    private val context = context.applicationContext
    private var speech: TextToSpeech? = null
    private var end: Job? = null

    var playing by mutableStateOf<TestSound?>(null)
        private set

    /** This phone cannot speak: no voice is installed. */
    var noVoice by mutableStateOf(false)
        private set

    fun play(test: TestSound, sound: SoundPreferences) {
        stop()
        playing = test
        if (test.cue == null) return speak(sound)
        sounds.play(test.cue)
        end = scope.launch {
            delay(SOUND_MILLIS)
            playing = null
        }
    }

    fun stop() {
        end?.cancel()
        end = null
        if (playing == TestSound.Voice) speech?.let { val _ = it.stop() }
        playing = null
    }

    /** The page has gone. */
    fun close() {
        stop()
        speech?.shutdown()
        speech = null
    }

    private fun speak(sound: SoundPreferences) {
        noVoice = false
        speech?.let { return say(it, sound) }
        speech = TextToSpeech(context) { status ->
            scope.launch {
                val voice = speech
                if (status == TextToSpeech.SUCCESS && voice != null) {
                    if (playing == TestSound.Voice) say(voice, sound)
                } else {
                    speech = null
                    fail()
                }
            }
        }
    }

    private fun say(voice: TextToSpeech, sound: SoundPreferences) {
        val language = voice.setLanguage(Locale.UK)
        if (language == TextToSpeech.LANG_MISSING_DATA || language == TextToSpeech.LANG_NOT_SUPPORTED) return fail()
        val _ = voice.setSpeechRate(sound.voiceRate.toFloatOrNull() ?: 1f)
        val _ = voice.setOnUtteranceProgressListener(Listener())
        val volume = Bundle().apply { putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, sound.volume / 100f) }
        if (voice.speak(LINE, TextToSpeech.QUEUE_FLUSH, volume, LINE) != TextToSpeech.SUCCESS) fail()
    }

    private fun fail() {
        if (playing == TestSound.Voice) playing = null
        noVoice = true
    }

    /** Called on a thread of the voice. */
    private inner class Listener : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) = Unit

        override fun onDone(utteranceId: String?) = ended()

        override fun onStop(utteranceId: String?, interrupted: Boolean) = Unit

        @Deprecated("Android still asks for it", ReplaceWith("onError(utteranceId, TextToSpeech.ERROR)"))
        override fun onError(utteranceId: String?) = ended()

        private fun ended() {
            val _ = scope.launch { if (playing == TestSound.Voice) playing = null }
        }
    }

    private companion object {
        const val SOUND_MILLIS = 900L
        const val LINE = "Nice. That knight jump wins the pawn on e5."
    }
}
