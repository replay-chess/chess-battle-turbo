package tech.playchess.replaychess.feature.game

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
 * This module holds every running or finished game, and practice against the engine.
 *
 * Screens of [AppRoute.Game], [AppRoute.Practice].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class GameScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface GameModule {
    @Binds
    @IntoSet
    fun screens(screens: GameScreens): FeatureScreens
}
