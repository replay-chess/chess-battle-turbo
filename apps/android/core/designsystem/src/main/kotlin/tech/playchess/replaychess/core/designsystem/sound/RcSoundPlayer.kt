package tech.playchess.replaychess.core.designsystem.sound

import android.content.Context
import android.media.AudioAttributes
import android.media.SoundPool
import tech.playchess.replaychess.core.designsystem.generated.RcSound

/**
 * Plays the short sounds of the app. They mix with music and never take the audio focus. A sound that is still loading is
 * skipped: a late click is worse than none.
 */
class RcSoundPlayer(context: Context) {
    private val appContext = context.applicationContext
    private val ready = mutableSetOf<Int>()
    private val ids = mutableMapOf<RcSound, List<Int>>()
    private val turns = mutableMapOf<RcSound, Int>()
    private var pool: SoundPool? = null

    @Synchronized
    fun prepare() {
        if (pool != null) return
        val attributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_GAME)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        val created = SoundPool.Builder().setMaxStreams(MAX_STREAMS).setAudioAttributes(attributes).build()
        created.setOnLoadCompleteListener { _, id, status -> if (status == 0) markReady(id) }
        RcSound.entries.forEach { sound -> ids[sound] = sound.resources.map { created.load(appContext, it, 1) } }
        pool = created
    }

    /** [gain]: 0 to 1. */
    @Synchronized
    fun play(sound: RcSound, gain: Float) {
        if (gain <= 0f) return
        prepare()
        val variants = ids[sound].orEmpty().filter { it in ready }
        if (variants.isEmpty()) return
        val turn = turns[sound] ?: 0
        turns[sound] = turn + 1
        val volume = gain.coerceAtMost(1f)
        pool?.play(variants[turn % variants.size], volume, volume, 1, 0, 1f)
    }

    @Synchronized
    fun release() {
        pool?.release()
        pool = null
        ready.clear()
        ids.clear()
    }

    @Synchronized
    private fun markReady(id: Int) {
        ready += id
    }

    private companion object {
        const val MAX_STREAMS = 4
    }
}
