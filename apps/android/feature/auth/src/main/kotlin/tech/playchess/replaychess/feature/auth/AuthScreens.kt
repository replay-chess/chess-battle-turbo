package tech.playchess.replaychess.feature.auth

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
 * This module holds sign in, sign up, reset password, onboarding.
 *
 * Screens of [AppRoute.SignIn], [AppRoute.SignUp], [AppRoute.ResetPassword], [AppRoute.Onboarding].
 * Add each with `registry.screen<…>`; until then the shell shows its placeholder for the route.
 */
internal class AuthScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface AuthModule {
    @Binds
    @IntoSet
    fun screens(screens: AuthScreens): FeatureScreens
}
