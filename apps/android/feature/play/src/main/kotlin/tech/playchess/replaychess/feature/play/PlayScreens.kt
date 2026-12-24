package tech.playchess.replaychess.feature.play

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
 * This module holds the Play hub, matchmaking, challenges, shared positions.
 *
 * Screens of [AppRoute.Play], [AppRoute.Queue], [AppRoute.ChallengeShare], [AppRoute.ChallengeInvite],
 * [AppRoute.LegendGame], [AppRoute.SharedPosition].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class PlayScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface PlayModule {
    @Binds
    @IntoSet
    fun screens(screens: PlayScreens): FeatureScreens
}
