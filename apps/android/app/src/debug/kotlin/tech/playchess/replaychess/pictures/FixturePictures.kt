package tech.playchess.replaychess.pictures

import coil3.ComponentRegistry
import coil3.ImageLoader
import coil3.Uri
import coil3.decode.DataSource
import coil3.decode.ImageSource
import coil3.fetch.Fetcher
import coil3.fetch.SourceFetchResult
import coil3.request.Options
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import okio.buffer
import okio.source
import javax.inject.Inject

/** `fixture://images/avatar-tal` of the scenarios is `packages/native-fixtures/images/avatar-tal.jpg`, an asset of this build. */
internal class FixturePictures @Inject constructor() : PictureComponents, Fetcher.Factory<Uri> {
    override fun addTo(registry: ComponentRegistry.Builder) {
        registry.add(this, Uri::class)
    }

    override fun create(data: Uri, options: Options, imageLoader: ImageLoader): Fetcher? {
        if (data.scheme != "fixture") return null
        val name = data.toString().substringAfterLast('/')
        return Fetcher {
            val file = options.context.assets.open("fixtures/images/$name.jpg").source().buffer()
            SourceFetchResult(ImageSource(file, options.fileSystem), "image/jpeg", DataSource.DISK)
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface FixturePicturesModule {
    @Binds fun components(pictures: FixturePictures): PictureComponents
}
