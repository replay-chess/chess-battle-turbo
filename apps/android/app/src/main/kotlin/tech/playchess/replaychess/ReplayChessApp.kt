package tech.playchess.replaychess

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import dagger.Lazy
import dagger.hilt.android.HiltAndroidApp
import tech.playchess.replaychess.pictures.PictureComponents
import java.util.Optional
import javax.inject.Inject

/** Start nothing here: a start is fast because nothing runs. A service starts when it is first asked for. */
@HiltAndroidApp
class ReplayChessApp : Application(), SingletonImageLoader.Factory {
    @Inject lateinit var pictures: Optional<Lazy<PictureComponents>>

    /** The one picture loader of the app, made for the first picture. `AsyncImage` uses it by itself. */
    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context).components { pictures.ifPresent { it.get().addTo(this) } }.build()
}
