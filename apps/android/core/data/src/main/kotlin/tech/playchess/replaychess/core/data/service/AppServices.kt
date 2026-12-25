package tech.playchess.replaychess.core.data.service

import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.staticCompositionLocalOf
import dagger.Lazy
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import java.util.Optional
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Every service of the app in one place, for composables: `LocalAppServices.current.haptics`. A view model asks Hilt for the
 * one interface it needs instead.
 *
 * Each service is made when it is first used. One that no module binds throws with the name of the module that should.
 */
@Singleton
class AppServices @Inject internal constructor(
    apiClient: Optional<Lazy<ApiClient>>,
    sessionStore: Optional<Lazy<SessionStore>>,
    preferencesStore: Optional<Lazy<PreferencesStore>>,
    socket: Optional<Lazy<Realtime>>,
    engineHost: Optional<Lazy<EngineHost>>,
    soundPlayer: Optional<Lazy<SoundPlayer>>,
    vibration: Optional<Lazy<Haptics>>,
    attemptOutbox: Optional<Lazy<Outbox>>,
    tracker: Optional<Lazy<Analytics>>,
    serverClock: Optional<Lazy<ServerClock>>,
    consentStore: Lazy<ConsentStore>,
    systemStatus: Lazy<SystemStatus>,
    pushSwitch: Lazy<PushSwitch>,
    purchaseCenter: Lazy<PurchaseCenter>,
    confirmation: Optional<Lazy<StepUp>>,
    backgroundWork: BackgroundWork,
) {
    val api: ApiClient by service(apiClient, "ApiClient", ":core:data")
    val session: SessionStore by service(sessionStore, "SessionStore", ":core:data")
    val prefs: PreferencesStore by service(preferencesStore, "PreferencesStore", ":core:data")
    val realtime: Realtime by service(socket, "Realtime", ":core:realtime")
    val engine: EngineHost by service(engineHost, "EngineHost", ":core:engine")
    val sounds: SoundPlayer by service(soundPlayer, "SoundPlayer", ":app")
    val haptics: Haptics by service(vibration, "Haptics", ":app")
    val outbox: Outbox by service(attemptOutbox, "Outbox", ":core:data")
    val analytics: Analytics by service(tracker, "Analytics", ":app")
    val clock: ServerClock by service(serverClock, "ServerClock", ":core:realtime")

    val consent: ConsentStore by lazy { consentStore.get() }
    val system: SystemStatus by lazy { systemStatus.get() }
    val push: PushSwitch by lazy { pushSwitch.get() }

    /** Buys, restores and unlocks. Its `state.isOpen` false hides every price and every buy button (ruling R11). */
    val purchases: PurchaseCenter by lazy { purchaseCenter.get() }

    /** Asks "Confirm It’s You" before something that cannot be taken back. */
    val stepUp: StepUp by lazy { confirmation.map { it.get() }.orElse(NoStepUp) }

    /** For the shell, which also runs while the core modules are not finished. */
    val sessionOrNull: SessionStore? = sessionStore.map { it.get() }.orElse(null)
    val prefsOrNull: PreferencesStore? = preferencesStore.map { it.get() }.orElse(null)

    init {
        backgroundWork.start()
    }

    private fun <T : Any> service(service: Optional<Lazy<T>>, name: String, module: String): kotlin.Lazy<T> = lazy {
        service.map { it.get() }.orElseThrow { IllegalStateException("$name is not bound: add a @Binds for it in $module") }
    }
}

val LocalAppServices: ProvidableCompositionLocal<AppServices> =
    staticCompositionLocalOf { error("LocalAppServices is only set inside the app shell") }
