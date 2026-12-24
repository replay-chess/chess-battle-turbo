package tech.playchess.replaychess.feature.review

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
 * This module holds the games list, the review and its sub screens.
 *
 * Screens of [AppRoute.Games], [AppRoute.Review], [AppRoute.ReviewComplete], [AppRoute.ReviewShare],
 * [AppRoute.LegendCompare].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class ReviewScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface ReviewModule {
    @Binds
    @IntoSet
    fun screens(screens: ReviewScreens): FeatureScreens
}
