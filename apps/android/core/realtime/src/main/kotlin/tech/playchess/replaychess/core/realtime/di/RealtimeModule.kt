package tech.playchess.replaychess.core.realtime.di

import dagger.Binds
import dagger.BindsOptionalOf
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.map
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.core.realtime.clock.MonotonicServerClock
import tech.playchess.replaychess.core.realtime.connection.AndroidPhoneState
import tech.playchess.replaychess.core.realtime.connection.ApiSocketTokens
import tech.playchess.replaychess.core.realtime.connection.PhoneState
import tech.playchess.replaychess.core.realtime.connection.RealtimeConnection
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.connection.SocketTokens
import tech.playchess.replaychess.core.realtime.fixture.FixtureSocket
import tech.playchess.replaychess.core.realtime.transport.OkHttpSocketTransport
import java.util.Optional
import javax.inject.Provider
import javax.inject.Singleton

/** What `:core:realtime` gives to the app. `LiveGames`, `OnlineQueue`, `Arenas`, `UserEvents` and `Presence` bind themselves. */
@Module
@InstallIn(SingletonComponent::class)
internal interface RealtimeModule {
    @Binds fun realtime(hub: RealtimeHub): Realtime

    @Binds fun tokens(tokens: ApiSocketTokens): SocketTokens

    @Binds fun phone(phone: AndroidPhoneState): PhoneState

    /** Only the debug build has one. */
    @BindsOptionalOf fun fixtures(): FixtureSocket

    companion object {
        @Provides
        @Singleton
        fun clock(options: LaunchOptions, fixtures: Optional<Provider<FixtureSocket>>): ServerClock =
            fixtureSocket(options, fixtures)?.clock ?: MonotonicServerClock()

        @Provides
        @Singleton
        fun hub(
            config: AppConfig,
            options: LaunchOptions,
            fixtures: Optional<Provider<FixtureSocket>>,
            auth: AuthProvider,
            tokens: SocketTokens,
            clock: ServerClock,
            phone: PhoneState,
        ): RealtimeHub = RealtimeConnection(
            transport = fixtureSocket(options, fixtures)?.transport ?: OkHttpSocketTransport(config.socketOrigin),
            tokens = tokens,
            clock = clock,
            phone = phone,
            account = auth.user.map { it.accountId },
            build = "android-${config.versionName}(${config.versionCode})",
            // One task at a time: the state of the socket, the games, the queue and the arenas has one owner.
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1)),
        )

        @Provides
        @IntoSet
        fun signOut(hub: Provider<RealtimeHub>): SignOutStep = SignOutStep { hub.get().leave() }

        private fun fixtureSocket(options: LaunchOptions, fixtures: Optional<Provider<FixtureSocket>>): FixtureSocket? =
            if (options.fixtures == null) null else fixtures.orElse(null)?.get()
    }
}
