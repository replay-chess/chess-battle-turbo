package tech.playchess.replaychess.core.data.di

import android.content.Context
import dagger.Binds
import dagger.BindsOptionalOf
import dagger.Lazy
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import dagger.multibindings.Multibinds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.Interceptor
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.ClerkAuthProvider
import tech.playchess.replaychess.core.data.fixture.FixtureWorld
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.http.ClockSeed
import tech.playchess.replaychess.core.data.http.HttpApiClient
import tech.playchess.replaychess.core.data.http.StreamSource
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.StoreClient
import tech.playchess.replaychess.core.data.purchase.UnavailableStore
import tech.playchess.replaychess.core.data.service.AccountConsent
import tech.playchess.replaychess.core.data.service.AccountOutbox
import tech.playchess.replaychess.core.data.service.AccountPreferences
import tech.playchess.replaychess.core.data.service.AccountSession
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AnalyticsSink
import tech.playchess.replaychess.core.data.service.AndroidPhoneState
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.AuthTokens
import tech.playchess.replaychess.core.data.service.ConsentStore
import tech.playchess.replaychess.core.data.service.DeviceGameFiles
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.GatedAnalytics
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.PersonFiles
import tech.playchess.replaychess.core.data.service.PersonFolder
import tech.playchess.replaychess.core.data.service.OutboxWorker
import tech.playchess.replaychess.core.data.service.PhoneState
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PushClickReporter
import tech.playchess.replaychess.core.data.service.PushGate
import tech.playchess.replaychess.core.data.service.PushRegistrar
import tech.playchess.replaychess.core.data.service.PushSwitch
import tech.playchess.replaychess.core.data.service.PushTokenSink
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.ServerStatus
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SignOutStep
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.AnswerStore
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.store.InstallationFile
import tech.playchess.replaychess.core.data.store.OutboxFile
import tech.playchess.replaychess.core.data.store.TextStore
import java.util.Optional
import javax.inject.Provider
import javax.inject.Singleton

/** The API client and the services over it. */
@Module
@InstallIn(SingletonComponent::class)
internal interface ClientModule {
    @Binds fun api(client: HttpApiClient): ApiClient

    @Binds fun streams(client: HttpApiClient): StreamSource

    @Binds fun session(session: AccountSession): SessionStore

    @Binds fun tokens(session: AccountSession): AuthTokens

    @Binds fun preferences(preferences: AccountPreferences): PreferencesStore

    @Binds fun outbox(outbox: AccountOutbox): Outbox

    @Binds fun consent(consent: AccountConsent): ConsentStore

    @Binds fun analytics(analytics: GatedAnalytics): Analytics

    @Binds fun status(status: ServerStatus): SystemStatus

    @Binds fun pushTokens(registrar: PushRegistrar): PushTokenSink

    @Binds fun pushClicks(registrar: PushRegistrar): PushClickReporter

    @Binds fun pushGate(registrar: PushRegistrar): PushGate

    @Binds fun pushSwitch(registrar: PushRegistrar): PushSwitch

    @Multibinds fun signOutSteps(): Set<SignOutStep>

    @Binds fun deviceGames(games: DeviceGameFiles): DeviceGames

    @Binds @IntoSet
    fun deviceGamesSignOut(games: DeviceGameFiles): SignOutStep

    @Binds fun personFiles(files: PersonFolder): PersonFiles

    @Binds @IntoSet
    fun personFilesSignOut(files: PersonFolder): SignOutStep

    /** `:app` fills it. Without one nothing is collected. */
    @BindsOptionalOf fun analyticsSink(): AnalyticsSink

    /** Only the debug build has one. */
    @BindsOptionalOf fun fixtures(): FixtureWorld

    companion object {
        @Provides
        @Singleton
        @AppScope
        fun scope(): CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        @Provides
        @Singleton
        @Storage
        fun storage(@ApplicationContext context: Context, options: LaunchOptions, fixtures: Optional<Lazy<FixtureWorld>>): Context =
            fixtureWorld(options, fixtures)?.storage ?: context

        @Provides
        @Singleton
        fun installation(@Storage context: Context, @AppScope scope: CoroutineScope) =
            InstallationFile(TextStore.open(context, InstallationFile.FILE, scope))

        @Provides
        @Singleton
        fun accounts(@Storage context: Context, @AppScope scope: CoroutineScope) =
            AccountFile(TextStore.open(context, AccountFile.FILE, scope))

        @Provides
        @Singleton
        fun device(@Storage context: Context, @AppScope scope: CoroutineScope) =
            DeviceFile(TextStore.open(context, DevicePreferences.FILE, scope))

        @Provides
        @Singleton
        fun auth(options: LaunchOptions, fixtures: Optional<Lazy<FixtureWorld>>, clerk: Provider<ClerkAuthProvider>): AuthProvider =
            fixtureWorld(options, fixtures)?.auth ?: clerk.get()

        @Provides
        @Singleton
        fun phone(phone: AndroidPhoneState, options: LaunchOptions, fixtures: Optional<Lazy<FixtureWorld>>): PhoneState {
            val world = fixtureWorld(options, fixtures) ?: return phone
            return object : PhoneState {
                override val online = world.online
                override val foreground = phone.foreground
            }
        }

        @Provides
        @Singleton
        fun client(
            config: AppConfig,
            options: LaunchOptions,
            fixtures: Optional<Lazy<FixtureWorld>>,
            auth: AuthProvider,
            answers: AnswerStore,
            signals: ApiSignals,
            phone: PhoneState,
            clock: Optional<Lazy<ServerClock>>,
        ) = HttpApiClient(
            siteOrigin = config.apiOrigin,
            clientHeader = config.clientHeader,
            auth = auth,
            answers = answers,
            signals = signals,
            network = phone,
            io = Dispatchers.IO,
            // Recorded answers stand in for the network, and their clock stands still.
            interceptors = fixtureWorld(options, fixtures)?.let { setOf(it.server) }
                ?: clock.map { setOf<Interceptor>(ClockSeed(it::get)) }.orElse(emptySet()),
        )

        @Provides
        @Singleton
        fun accountOutbox(
            api: ApiClient,
            auth: AuthProvider,
            file: OutboxFile,
            schedule: OutboxWorker.Schedule,
            @AppScope scope: CoroutineScope,
        ) = AccountOutbox(api, auth, file, schedule, scope, Dispatchers.IO)

        @Provides
        @Singleton
        fun purchases(
            config: AppConfig,
            options: LaunchOptions,
            fixtures: Optional<Lazy<FixtureWorld>>,
            store: Optional<Lazy<StoreClient>>,
            api: ApiClient,
            session: SessionStore,
            analytics: Analytics,
            @AppScope scope: CoroutineScope,
        ) = PurchaseCenter(
            isEnabled = config.storePurchases,
            // Without the switch Google Play is not even asked.
            store = fixtureWorld(options, fixtures)?.store
                ?: store.filter { config.storePurchases }.map { it.get() }.orElse(UnavailableStore),
            api = api,
            session = session,
            analytics = analytics,
            scope = scope,
        )

        /** Made only when a scenario is asked for: a debug build without one is the real app. */
        private fun fixtureWorld(options: LaunchOptions, fixtures: Optional<Lazy<FixtureWorld>>): FixtureWorld? =
            if (options.fixtures == null) null else fixtures.orElse(null)?.get()
    }
}
