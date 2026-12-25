package tech.playchess.replaychess.launch

import android.content.Context
import android.content.Intent
import android.util.Log
import dagger.Binds
import dagger.Lazy
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import tech.playchess.replaychess.core.board.gallery.GalleryActivity
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.TicketSignIn
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import javax.inject.Inject

/**
 * `adb shell am start -S -n tech.playchess.app/tech.playchess.replaychess.MainActivity --es rc_fixtures member --es rc_route /train`
 *
 * `--es rc_socket live-middlegame` starts a socket script of the scenario.
 *
 * `--es rc_store pending` makes the store of a scenario behave that way: see `FixtureStore.Behaviour`.
 *
 * `--es rc_server local` asks the server on this Mac (`http://10.0.2.2:3100` in the emulator) instead of the dev deployment.
 * Accounts, data and the socket are the same.
 *
 * `--es rc_ticket <ticket>` signs in with a sign-in ticket of Clerk's development instance, which works once.
 *
 * `--es rc_route /dev/gallery` (or `/dev/gallery/buttons`) shows every component and state of the design system and the board.
 *
 * `--es rc_screen '{"type":"tech.playchess.replaychess.core.data.route.AppRoute.BlockedPlayers"}'` opens a screen or sheet that
 * has no address, as JSON of its `AppRoute`.
 *
 * `--es rc_moment ended` ends the session a few seconds after the start without asking for it, as an expired one does.
 * `--es rc_moment consent` asks about analytics again, which a scenario has answered.
 *
 * `-S` stops the app first: a scenario and the server are chosen once per process.
 */
internal class DebugLaunchHook @Inject constructor(
    private val options: LaunchOptions,
    private val tickets: Lazy<TicketSignIn>,
    private val auth: Lazy<AuthProvider>,
    private val session: Lazy<SessionStore>,
    private val preferences: Lazy<PreferencesStore>,
    @param:AppScope private val scope: CoroutineScope,
    @param:ApplicationContext private val context: Context,
) : LaunchHook {
    override fun read(intent: Intent): String? {
        intent.getStringExtra("rc_fixtures")?.takeIf(String::isNotBlank)?.let { scenario ->
            options.fixtures = scenario
            Log.i("ReplayChess", "Fixture scenario: $scenario")
        }
        if (intent.getStringExtra("rc_server") == "local") options.apiOrigin = LOCAL_SERVER
        options.store = intent.getStringExtra("rc_store")?.takeIf(String::isNotBlank)
        options.socketScript = intent.getStringExtra("rc_socket")?.takeIf(String::isNotBlank)
        intent.getStringExtra("rc_ticket")?.takeIf(String::isNotBlank)?.let { tickets.get().start(it) }
        when (intent.getStringExtra("rc_moment")) {
            "ended" -> endSession()
            "consent" -> scope.launch {
                delay(MOMENT_MILLIS)
                preferences.get().updateDevice { it.copy(consentAnsweredAt = null) }
            }
        }
        val route = intent.getStringExtra("rc_route")?.takeIf(String::isNotBlank)
        if (route != null && GalleryActivity.open(context, route)) return null
        return route
    }

    override fun screen(intent: Intent): AppRoute? = intent.getStringExtra("rc_screen")?.takeIf(String::isNotBlank)
        ?.let { Json.decodeFromString(AppRoute.serializer(), it) }

    private fun endSession() {
        scope.launch {
            session.get().state.first { it is SessionState.SignedIn }
            delay(MOMENT_MILLIS)
            // Not through the session store: that would be a sign-out of the person.
            auth.get().signOut()
        }
    }

    private companion object {
        const val MOMENT_MILLIS = 3_000L

        /** The Mac, seen from the emulator. `network_security_config.xml` of the debug build allows clear text only there. */
        const val LOCAL_SERVER = "http://10.0.2.2:3100"
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface DebugLaunchModule {
    @Binds fun hook(hook: DebugLaunchHook): LaunchHook
}
