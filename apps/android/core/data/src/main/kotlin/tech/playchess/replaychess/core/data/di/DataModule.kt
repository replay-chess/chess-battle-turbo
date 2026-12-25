package tech.playchess.replaychess.core.data.di

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.LichessReturns
import javax.inject.Singleton

/** What `:core:data` gives to the app. The API client, the stores and the outbox are bound here. */
@Module
@InstallIn(SingletonComponent::class)
internal object DataModule {
    @Provides
    @Singleton
    fun routeParser(config: AppConfig): RouteParser = RouteParser(config.siteOrigin)

    @Provides
    @Singleton
    fun lichessReturns(config: AppConfig): LichessReturns = LichessReturns(config.siteOrigin)

    @Provides
    @Singleton
    fun launchOptions(): LaunchOptions = LaunchOptions()
}
