package tech.playchess.replaychess.feature.coach

import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import kotlinx.coroutines.flow.Flow
import tech.playchess.replaychess.core.data.api.CoachEvent
import tech.playchess.replaychess.core.data.api.CoachStream
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.realtime.user.UserEvents
import javax.inject.Inject

/** The conversation with the coach, about one game or in general (`08` section 13). */
internal class CoachScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Coach> { CoachScreen(CoachLink(question = it.question)) }
        screen<AppRoute.ReviewCoach> { CoachScreen(CoachLink(it.ref, it.ply, it.explain, it.question)) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface CoachModule {
    @Binds
    @IntoSet
    fun screens(screens: CoachScreens): FeatureScreens

    companion object {
        @Provides
        fun coach(stream: CoachStream): CoachAnswers = object : CoachAnswers {
            override fun ask(question: CoachQuestion): Flow<CoachEvent> = stream.ask(question)

            override fun retry(coachMessageRef: String): Flow<CoachEvent> = stream.retry(coachMessageRef)
        }

        @Provides
        fun news(user: UserEvents): CoachNews = CoachNews(user.events, user.resync)
    }
}
