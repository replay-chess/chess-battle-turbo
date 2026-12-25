package tech.playchess.replaychess.feature.profile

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
 * This module holds the own and other profiles.
 *
 * Screens of [AppRoute.Profile], [AppRoute.Player], [AppRoute.PlayerByRef], [AppRoute.ProfileEdit].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class ProfileScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface ProfileModule {
    @Binds
    @IntoSet
    fun screens(screens: ProfileScreens): FeatureScreens
}
