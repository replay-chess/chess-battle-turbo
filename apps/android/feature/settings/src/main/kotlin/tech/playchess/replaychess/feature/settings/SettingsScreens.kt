package tech.playchess.replaychess.feature.settings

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
 * This module holds settings, help, contact, legal texts.
 *
 * Screens of [AppRoute.Settings], [AppRoute.SettingsDetail], [AppRoute.Help], [AppRoute.Contact], [AppRoute.Legal].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class SettingsScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface SettingsModule {
    @Binds
    @IntoSet
    fun screens(screens: SettingsScreens): FeatureScreens
}
