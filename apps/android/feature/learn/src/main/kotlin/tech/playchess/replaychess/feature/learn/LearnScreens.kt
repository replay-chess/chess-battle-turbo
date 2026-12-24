package tech.playchess.replaychess.feature.learn

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject

/**
 * This module holds legends, positions, openings, drills, lessons.
 *
 * Screens of [AppRoute.Learn], [AppRoute.Legend], [AppRoute.LegendPosition], [AppRoute.Opening],
 * [AppRoute.OpeningDrill], [AppRoute.Lesson].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class LearnScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface LearnModule {
    @Binds
    @IntoSet
    fun screens(screens: LearnScreens): FeatureScreens
}
