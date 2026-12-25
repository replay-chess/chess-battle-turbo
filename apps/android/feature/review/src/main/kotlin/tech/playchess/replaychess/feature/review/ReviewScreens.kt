package tech.playchess.replaychess.feature.review

import android.content.Context
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.feature.review.archive.ArchiveScreen
import tech.playchess.replaychess.feature.review.compare.CompareScreen
import tech.playchess.replaychess.feature.review.compare.NarrationSounds
import tech.playchess.replaychess.feature.review.compare.RecordedSound
import tech.playchess.replaychess.feature.review.complete.CompleteScreen
import tech.playchess.replaychess.feature.review.game.ReviewScreen
import tech.playchess.replaychess.feature.review.practice.PracticeScreen
import tech.playchess.replaychess.feature.review.share.ShareReviewScreen
import tech.playchess.replaychess.feature.review.share.SharedReviewScreen
import javax.inject.Inject
import javax.inject.Qualifier

/** My Games, the review of a game and what follows it: share, the legend comparison and practice (`08`). */
internal class ReviewScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Games> { ArchiveScreen(it) }
        screen<AppRoute.Review> { ReviewScreen(it) }
        screen<AppRoute.ReviewComplete> { CompleteScreen(it) }
        screen<AppRoute.ReviewShare> { ShareReviewScreen(it) }
        screen<AppRoute.SharedReview> { SharedReviewScreen(it) }
        screen<AppRoute.LegendCompare> { CompareScreen(it) }
        screen<AppRoute.Practice> { PracticeScreen(it) }
    }
}

/** What the server tells about the games of this person, while the app is connected. */
internal class GameNews(
    val events: Flow<UserEvent>,
    /** Something may have been missed: load again. */
    val resync: Flow<Unit>,
)

/** For work that takes longer than a frame. */
@Qualifier
@Retention(AnnotationRetention.BINARY)
internal annotation class Cpu

@Module
@InstallIn(SingletonComponent::class)
internal interface ReviewModule {
    @Binds
    @IntoSet
    fun screens(screens: ReviewScreens): FeatureScreens

    companion object {
        @Provides
        fun news(user: UserEvents): GameNews = GameNews(user.events, user.resync)

        @Provides
        fun sounds(@ApplicationContext context: Context): NarrationSounds = NarrationSounds { RecordedSound(context, it) }

        @Provides
        @Cpu
        fun cpu(): CoroutineDispatcher = Dispatchers.Default
    }
}
