package tech.playchess.replaychess.feature.coach

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.getSystemService
import androidx.lifecycle.compose.LifecycleResumeEffect
import tech.playchess.replaychess.core.chess.game.MoveProse
import java.util.Locale

/** Reads an answer aloud with the voice of the phone. Used on the main thread; music gets quieter while it speaks. */
internal class CoachVoice(private val context: Context) {
    /** The turn that is being read. */
    var speaking: String? by mutableStateOf(null)
        private set

    /** This phone cannot read aloud. */
    var hasFailed: Boolean by mutableStateOf(false)
        internal set

    private val main = Handler(Looper.getMainLooper())
    private var engine: TextToSpeech? = null
    private var isReady = false
    private var waiting: (() -> Unit)? = null
    private val audio = context.getSystemService<AudioManager>()
    private val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(sound).build()

    /** Reads [text], or stops when [id] is being read. [rate]: 1 is normal. */
    fun toggle(id: String, text: String, rate: Float) {
        val wasSpeaking = speaking
        stop()
        if (wasSpeaking == id) return
        speaking = id
        whenReady {
            val voice = engine ?: return@whenReady
            voice.setSpeechRate(rate)
            voice.setAudioAttributes(sound)
            audio?.requestAudioFocus(focus)
            if (voice.speak(spoken(text), TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) failed()
        }
    }

    fun stop() {
        waiting = null
        if (speaking == null) return
        speaking = null
        engine?.stop()
        audio?.abandonAudioFocusRequest(focus)
    }

    fun close() {
        stop()
        engine?.shutdown()
        engine = null
        isReady = false
    }

    private fun whenReady(speak: () -> Unit) {
        if (isReady) return speak()
        waiting = speak
        if (engine == null) engine = TextToSpeech(context.applicationContext) { status -> main.post { started(status) } }
    }

    private fun started(status: Int) {
        val voice = engine ?: return
        val hasWords = status == TextToSpeech.SUCCESS && voice.setLanguage(Locale.US) >= TextToSpeech.LANG_AVAILABLE
        if (!hasWords) return failed()
        voice.setOnUtteranceProgressListener(Progress())
        isReady = true
        waiting?.invoke()
        waiting = null
    }

    private fun failed() {
        close()
        hasFailed = true
    }

    /** Called on a thread of the voice. */
    private inner class Progress : UtteranceProgressListener() {
        override fun onStart(id: String?) = Unit

        override fun onDone(id: String?) = ended(id)

        @Deprecated("The one with the code calls it", ReplaceWith("onError(id, 0)"))
        override fun onError(id: String?) = ended(id)

        private fun ended(id: String?) {
            main.post { if (speaking == id) stop() }
        }
    }

    companion object {
        private val PIECES = mapOf('K' to "king", 'Q' to "queen", 'R' to "rook", 'B' to "bishop", 'N' to "knight")

        /** "19.Rxf5+" is "rook takes f5 check". */
        fun spoken(text: String): String = MoveProse.parts(text).joinToString("") { part -> part.san?.let { spoken(it, part.text) } ?: part.text }

        private fun spoken(san: String, written: String): String {
            val end = if (written.endsWith("+")) " check" else if (written.endsWith("#")) " mate" else ""
            if (san.startsWith("O-O-O")) return "castles queenside$end"
            if (san.startsWith("O-O")) return "castles kingside$end"
            val words = mutableListOf<String>()
            for (letter in san) {
                when {
                    letter in PIECES -> words += PIECES.getValue(letter)
                    letter == 'x' -> words += "takes"
                    letter == '=' -> words += "becomes a"
                    // "f" and "5" are one square.
                    letter.isDigit() && words.lastOrNull()?.length == 1 -> words[words.lastIndex] += letter
                    else -> words += letter.toString()
                }
            }
            return words.joinToString(" ") + end
        }
    }
}

/** Silent as soon as the screen is not in front any more. */
@Composable
internal fun rememberCoachVoice(): CoachVoice {
    val context = LocalContext.current
    val voice = remember { CoachVoice(context) }
    LifecycleResumeEffect(voice) { onPauseOrDispose { voice.stop() } }
    DisposableEffect(voice) { onDispose { voice.close() } }
    return voice
}
