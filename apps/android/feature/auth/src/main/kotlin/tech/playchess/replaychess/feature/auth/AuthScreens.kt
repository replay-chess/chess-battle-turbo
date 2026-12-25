package tech.playchess.replaychess.feature.auth

import dagger.Binds
import dagger.BindsOptionalOf
import dagger.Lazy
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.feature.auth.onboarding.LichessGateway
import tech.playchess.replaychess.feature.auth.onboarding.LichessInBrowser
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingScreen
import tech.playchess.replaychess.feature.auth.signin.AuthFlowScreen
import tech.playchess.replaychess.feature.auth.signin.AuthGateway
import tech.playchess.replaychess.feature.auth.signin.AuthPage
import tech.playchess.replaychess.feature.auth.signin.ClerkAuthGateway
import tech.playchess.replaychess.feature.auth.stepup.StepUpDesk
import tech.playchess.replaychess.feature.auth.stepup.StepUpLayer
import java.util.Optional
import javax.inject.Inject
import kotlin.jvm.optionals.getOrNull

/** Sign in, sign up, a new password, the set-up after the first sign-in, and "Confirm It’s You". */
internal class AuthScreens @Inject constructor(private val desk: StepUpDesk) : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.SignIn> { AuthFlowScreen(AuthPage.SignIn, it.returnTo) }
        screen<AppRoute.SignUp> { AuthFlowScreen(AuthPage.SignUp, it.returnTo) }
        screen<AppRoute.ResetPassword> { AuthFlowScreen(AuthPage.ResetEmail) }
        screen<AppRoute.Onboarding> { OnboardingScreen(it.step) }
        layer { StepUpLayer(desk) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface AuthModule {
    @Binds
    @IntoSet
    fun screens(screens: AuthScreens): FeatureScreens

    @Binds
    fun stepUp(desk: StepUpDesk): StepUp

    @BindsOptionalOf
    fun doubles(): AuthDoubles

    companion object {
        /** Not a singleton: every flow has its own attempt. */
        @Provides
        fun auth(doubles: Optional<AuthDoubles>, clerk: Lazy<ClerkAuthGateway>): AuthGateway = doubles.getOrNull()?.auth ?: clerk.get()

        @Provides
        fun lichess(doubles: Optional<AuthDoubles>, browser: Lazy<LichessInBrowser>): LichessGateway =
            doubles.getOrNull()?.lichess ?: browser.get()
    }
}
