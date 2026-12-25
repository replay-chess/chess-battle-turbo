package tech.playchess.replaychess.core.data.di

import dagger.BindsOptionalOf
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.Multibinds
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.purchase.StoreClient
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AuthTokens
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PushClickReporter
import tech.playchess.replaychess.core.data.service.PushTokenSink
import tech.playchess.replaychess.core.data.service.PushTokenSource
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.StepUp

/**
 * One slot per service. A slot lets the app build and run while nothing fills it; the module that owns the service fills it
 * with a `@Binds @Singleton`, see `DataModule`, `RealtimeModule` and `EngineModule`. Nothing changes here for that.
 */
@Module
@InstallIn(SingletonComponent::class)
internal interface ServiceSlots {
    @Multibinds fun screens(): Set<FeatureScreens>

    @BindsOptionalOf fun api(): ApiClient

    @BindsOptionalOf fun session(): SessionStore

    @BindsOptionalOf fun tokens(): AuthTokens

    @BindsOptionalOf fun preferences(): PreferencesStore

    @BindsOptionalOf fun outbox(): Outbox

    @BindsOptionalOf fun realtime(): Realtime

    @BindsOptionalOf fun engine(): EngineHost

    @BindsOptionalOf fun sounds(): SoundPlayer

    @BindsOptionalOf fun haptics(): Haptics

    @BindsOptionalOf fun analytics(): Analytics

    @BindsOptionalOf fun clock(): ServerClock

    @BindsOptionalOf fun pushTokens(): PushTokenSink

    @BindsOptionalOf fun pushClicks(): PushClickReporter

    /** `:app` fills it. Without one no phone is registered. */
    @BindsOptionalOf fun pushSource(): PushTokenSource

    @BindsOptionalOf fun store(): StoreClient

    @BindsOptionalOf fun stepUp(): StepUp
}
