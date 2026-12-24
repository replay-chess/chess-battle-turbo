package tech.playchess.replaychess.feature.train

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
 * This module holds the Train hub, Mistake Bank, the runner, summaries, the weakness profile.
 *
 * Screens of [AppRoute.Train], [AppRoute.MistakeBank], [AppRoute.TrainSession], [AppRoute.SessionSummary],
 * [AppRoute.WeaknessProfile].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class TrainScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface TrainModule {
    @Binds
    @IntoSet
    fun screens(screens: TrainScreens): FeatureScreens
}
