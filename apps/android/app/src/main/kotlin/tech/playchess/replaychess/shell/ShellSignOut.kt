package tech.playchess.replaychess.shell

import android.content.Context
import androidx.core.app.NotificationManagerCompat
import coil3.SingletonImageLoader
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.data.service.SignOutStep
import javax.inject.Inject

/** What the app module knows of the person: notifications on the phone, pictures, and an answer of Lichess nobody has used. */
internal class ShellSignOut @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val lichess: LichessReturns,
) : SignOutStep {
    override suspend fun onSignOut() {
        NotificationManagerCompat.from(context).cancelAll()
        lichess.consume()
        val pictures = SingletonImageLoader.get(context)
        pictures.memoryCache?.clear()
        withContext(Dispatchers.IO) { pictures.diskCache?.clear() }
    }
}
