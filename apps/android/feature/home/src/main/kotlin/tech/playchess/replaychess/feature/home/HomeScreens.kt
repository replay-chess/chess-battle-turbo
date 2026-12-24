package tech.playchess.replaychess.feature.home

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject

/** The first tab. Search ([AppRoute.Search]) belongs to this module too; until it has a screen the shell shows its placeholder. */
internal class HomeScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = registry.screen<AppRoute.Home> { HomeScreen() }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface HomeModule {
    @Binds
    @IntoSet
    fun screens(screens: HomeScreens): FeatureScreens
}
