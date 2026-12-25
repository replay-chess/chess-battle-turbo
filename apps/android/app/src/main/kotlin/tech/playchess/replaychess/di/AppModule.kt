package tech.playchess.replaychess.di

import dagger.Binds
import dagger.BindsOptionalOf
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.BuildConfig
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.service.AnalyticsSink
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.PushTokenSource
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.feedback.AppHaptics
import tech.playchess.replaychess.feedback.AppSounds
import tech.playchess.replaychess.feedback.PostHogSink
import tech.playchess.replaychess.launch.LaunchHook
import tech.playchess.replaychess.pictures.PictureComponents
import tech.playchess.replaychess.push.PushTokens
import tech.playchess.replaychess.shell.ShellSignOut
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
internal interface AppModule {
    @Binds fun haptics(haptics: AppHaptics): Haptics

    @Binds fun sounds(sounds: AppSounds): SoundPlayer

    @Binds fun analytics(analytics: PostHogSink): AnalyticsSink

    @Binds fun pushTokens(tokens: PushTokens): PushTokenSource

    @Binds
    @IntoSet
    fun signOut(step: ShellSignOut): SignOutStep

    /** Not in the release build. */
    @BindsOptionalOf fun launchHook(): LaunchHook

    /** Only the debug build has one. */
    @BindsOptionalOf fun pictures(): PictureComponents

    companion object {
        @Provides
        @Singleton
        fun config(options: LaunchOptions): AppConfig = AppConfig(
            siteOrigin = BuildConfig.SITE_ORIGIN,
            socketOrigin = BuildConfig.SOCKET_ORIGIN,
            clerkPublishableKey = BuildConfig.CLERK_PUBLISHABLE_KEY,
            environment = BuildConfig.APP_ENV,
            versionName = BuildConfig.VERSION_NAME,
            versionCode = BuildConfig.VERSION_CODE,
            storePurchases = BuildConfig.RC_STORE_PURCHASES,
            apiOrigin = options.apiOrigin ?: BuildConfig.SITE_ORIGIN,
        )

        @Provides
        @Singleton
        fun screens(features: Set<@JvmSuppressWildcards FeatureScreens>): ScreenRegistry = ScreenRegistry(features)
    }
}
