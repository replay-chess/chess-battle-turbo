package tech.playchess.replaychess.feature.review.compare

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import java.io.IOException

/** A recording from the internet. Other sound stops while it plays; a call or pulled earphones pause it. */
internal class RecordedSound(context: Context, url: String) : NarrationSound {
    override var state: NarrationSound.State = NarrationSound.State.Paused
        private set

    private val context = context.applicationContext
    private val audio = context.getSystemService<AudioManager>()
    private val attributes =
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener({ if (it < 0) pause() }, Handler(Looper.getMainLooper()))
        .build()
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = pause()
    }
    private val player = MediaPlayer()
    private var isPrepared = false
    private var isListening = false

    /** Where it goes on, until the recording has got there. */
    private var target: Double? = null
    private var rate = 1f

    init {
        player.setAudioAttributes(attributes)
        player.setOnPreparedListener {
            isPrepared = true
            target?.let(::seek)
            if (state == NarrationSound.State.Waiting) run()
        }
        player.setOnSeekCompleteListener { target = null }
        player.setOnErrorListener { _, _, _ ->
            stopped(NarrationSound.State.Failed)
            true
        }
        player.setOnInfoListener { _, what, _ ->
            if (state != NarrationSound.State.Paused) {
                if (what == MediaPlayer.MEDIA_INFO_BUFFERING_START) state = NarrationSound.State.Waiting
                if (what == MediaPlayer.MEDIA_INFO_BUFFERING_END) state = NarrationSound.State.Playing
            }
            false
        }
        player.setOnCompletionListener { stopped(NarrationSound.State.Ended) }
        try {
            player.setDataSource(url)
            player.prepareAsync()
        } catch (_: IOException) {
            state = NarrationSound.State.Failed
        } catch (_: IllegalArgumentException) {
            state = NarrationSound.State.Failed
        }
    }

    override val position: Double get() = target ?: if (isPrepared) player.currentPosition / 1_000.0 else 0.0

    override fun play(rate: Float) {
        this.rate = rate
        if (state == NarrationSound.State.Failed) return
        listen(true)
        if (audio?.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_FAILED) return
        state = NarrationSound.State.Waiting
        if (isPrepared) run()
    }

    private fun run() {
        player.start()
        player.playbackParams = PlaybackParams().setSpeed(rate)
        state = NarrationSound.State.Playing
    }

    override fun pause() {
        if (state == NarrationSound.State.Failed) return
        if (isPrepared && player.isPlaying) player.pause()
        stopped(NarrationSound.State.Paused)
    }

    override fun seek(seconds: Double) {
        target = seconds
        if (isPrepared) player.seekTo((seconds * 1_000).toLong(), MediaPlayer.SEEK_CLOSEST)
    }

    private fun stopped(now: NarrationSound.State) {
        state = now
        audio?.abandonAudioFocusRequest(focus)
        listen(false)
    }

    private fun listen(wanted: Boolean) {
        if (wanted == isListening) return
        isListening = wanted
        if (wanted) {
            val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
            ContextCompat.registerReceiver(context, unplugged, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        } else {
            context.unregisterReceiver(unplugged)
        }
    }

    override fun close() {
        pause()
        isPrepared = false
        state = NarrationSound.State.Failed
        player.release()
    }
}
