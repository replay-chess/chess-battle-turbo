package tech.playchess.replaychess.core.data.fixture

import android.content.Context
import android.content.ContextWrapper
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import dagger.Binds
import dagger.Lazy
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.LinkedAccountsApi
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.PreferencesStore
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The scenario `LaunchOptions.fixtures`, or [OFFLINE]: a member who used the app yesterday and has no connection now. An
 * unknown name stops the app, because a screenshot of the wrong data helps nobody.
 */
@Singleton
internal class DebugFixtureWorld @Inject constructor(
    @ApplicationContext context: Context,
    options: LaunchOptions,
    private val api: Lazy<ApiClient>,
    private val preferences: Lazy<PreferencesStore>,
    @AppScope scope: CoroutineScope,
) : FixtureWorld, FixtureSignIn {
    private val isOffline = options.fixtures == OFFLINE
    private val scenario = requireNotNull(FixtureFiles(context).scenario(if (isOffline) MEMBER else options.fixtures.orEmpty())) {
        "No fixture scenario \"${options.fixtures}\": see packages/native-fixtures/scenarios/index.json"
    }
    private val user = MutableStateFlow<AuthUser>(AuthUser.Loading())

    override val server = FixtureServer(scenario)
    override val auth: AuthProvider = FixtureAuth()
    private val network = MutableStateFlow(true)
    override val online: StateFlow<Boolean> = network.asStateFlow()
    override val storage: Context = FixtureStorage(context)
    override val store = FixtureStore(
        FixtureStore.Behaviour.of(options.store),
        // This Google account pays for the membership already.
        owned = if (scenario.chain.any { it.scenario == GOOGLE_MEMBER }) listOf(FixtureStore.purchase(StorePlan.Monthly, acknowledged = true)) else emptyList(),
    )

    init {
        scope.launch {
            preferences.get().updateDevice { device ->
                device.copy(
                    // Answered, so that the question does not lie over every screenshot.
                    consentAnsweredAt = options.frozenNow,
                    planDeclinedBy = listOfNotNull(scenario.session.userRef.takeIf { scenario.session.planSkipped }),
                )
            }
            if (isOffline) {
                // The app still shows its splash screen: Clerk knows only who was here the last time.
                user.value = AuthUser.Loading(ACCOUNT)
                readEverything()
                server.isOffline = true
                network.value = false
            }
            user.value = if (scenario.session.signedIn) AuthUser.Known(ACCOUNT) else AuthUser.None
        }
    }

    override fun signIn() {
        if (scenario.session.userRef != null) user.value = AuthUser.Known(ACCOUNT)
    }

    /** What the phone has kept since yesterday. */
    private suspend fun readEverything() = coroutineScope {
        val requests = listOf(
            MeApi.me(), MeApi.preferences(), MeApi.home(), TrainApi.today(), TrainApi.bank(), TrainApi.weakness(), GamesApi.mine(),
            PlayApi.hub(), LinkedAccountsApi.list(), CatalogApi.lessons(), CatalogApi.legends(), ProfileApi.overview(), SupportApi.help(),
        )
        for (request in requests) launch {
            try {
                api.get().send(request.copy(keep = true))
            } catch (_: ApiException) {
                // Then the phone does not have it.
            }
        }
    }

    private inner class FixtureAuth : AuthProvider {
        override val user: StateFlow<AuthUser> get() = this@DebugFixtureWorld.user.asStateFlow()

        override suspend fun token(forceRefresh: Boolean): String? = user.value.accountId?.let { "fixture" }

        override suspend fun signOut() {
            this@DebugFixtureWorld.user.value = AuthUser.None
        }

        override fun retry() = Unit
    }

    /** Folders of its own, empty at every start. */
    private class FixtureStorage(context: Context) : ContextWrapper(context) {
        private val folder = File(context.noBackupFilesDir, "fixtures").apply {
            deleteRecursively()
            mkdirs()
        }

        override fun getApplicationContext(): Context = this

        override fun getFilesDir(): File = folder

        override fun getDatabasePath(name: String): File = File(folder, name)

        /** Android 8.0 opens a database this way and not by its path. */
        override fun openOrCreateDatabase(
            name: String,
            mode: Int,
            factory: SQLiteDatabase.CursorFactory?,
            errorHandler: DatabaseErrorHandler?,
        ): SQLiteDatabase = super.openOrCreateDatabase(getDatabasePath(name).path, mode, factory, errorHandler)
    }

    private companion object {
        const val OFFLINE = "offline"
        const val MEMBER = "member-default"
        const val GOOGLE_MEMBER = "store-member-android"

        /** Not a Clerk id. */
        const val ACCOUNT = "fixture"
    }
}

/** For the double of the sign-in service: the person of the scenario comes back. Without one, as in "signed-out", nothing happens. */
interface FixtureSignIn {
    fun signIn()
}

@Module
@InstallIn(SingletonComponent::class)
internal interface DebugFixtureModule {
    @Binds fun world(world: DebugFixtureWorld): FixtureWorld

    @Binds fun signIn(world: DebugFixtureWorld): FixtureSignIn
}
