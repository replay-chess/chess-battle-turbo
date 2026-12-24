package tech.playchess.replaychess.feature.membership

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
 * This module holds the paywall and purchases.
 *
 * Screens of [AppRoute.Paywall].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class MembershipScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface MembershipModule {
    @Binds
    @IntoSet
    fun screens(screens: MembershipScreens): FeatureScreens
}
