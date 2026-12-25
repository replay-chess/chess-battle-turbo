package tech.playchess.replaychess.feature.testing

import androidx.compose.runtime.Composable
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.PushOn
import tech.playchess.replaychess.core.data.service.PushSwitch
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast

const val ORIGIN = "https://replaychess.example.com"

val TEST_CONFIG = AppConfig(
    siteOrigin = ORIGIN,
    socketOrigin = "wss://socket.example.com",
    clerkPublishableKey = "",
    environment = "test",
    versionName = "1.0",
    versionCode = 1,
    storePurchases = true,
)

/** The person of a scenario; `signed-out` has none. */
fun personOf(scenario: String): SessionState {
    val answer = Fixtures(scenario).answer("GET", "/api/me")
    if (answer == null || answer.status != 200) return SessionState.SignedOut
    return SessionState.SignedIn(RcJson.decodeFromJsonElement(MeData.serializer(), (answer.body as JsonObject).getValue("data")))
}

class FakeSession(start: SessionState) : SessionStore {
    constructor(scenario: String = "member-default") : this(personOf(scenario))

    override val state = MutableStateFlow(start)

    override suspend fun refresh() = Unit

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }
}

class FakePreferences(start: Preferences = Preferences()) : PreferencesStore {
    override val preferences = MutableStateFlow(start)
    override val sync = MutableStateFlow(PreferencesSync.Idle)
    override val device = MutableStateFlow(DevicePreferences())

    override fun update(change: (Preferences) -> Preferences) {
        preferences.value = change(preferences.value)
    }

    override fun updateDevice(change: (DevicePreferences) -> DevicePreferences) {
        device.value = change(device.value)
    }

    override suspend fun refresh() = Unit

    override suspend fun flush() = Unit
}

class FakeRealtime : Realtime {
    override val status = MutableStateFlow(RealtimeStatus.Live)
    override val auth: StateFlow<RealtimeAuth> = MutableStateFlow(RealtimeAuth.Ok)

    /** The holds that are open now. */
    val holds = mutableListOf<RealtimeHold>()
    private val named = mutableMapOf<String, MutableSharedFlow<JsonObject>>()

    override fun hold(reason: RealtimeHold): AutoCloseable {
        holds += reason
        return AutoCloseable { holds -= reason }
    }

    override fun events(name: String): Flow<JsonObject> = flowOf(name)

    private fun flowOf(name: String) = named.getOrPut(name) { MutableSharedFlow(extraBufferCapacity = 16) }

    fun emit(name: String, payload: JsonObject = JsonObject(emptyMap())) {
        flowOf(name).tryEmit(payload)
    }

    override suspend fun command(name: String, payload: JsonObject, timeoutMillis: Long): CommandResult = CompletableDeferred<CommandResult>().await()

    override fun onEveryConnect(join: suspend () -> Unit): AutoCloseable = AutoCloseable {}
}

class FakeStatus : SystemStatus {
    override val notice = MutableStateFlow<SystemNotice?>(null)
    override val updateRequired: StateFlow<UpdateRequired?> = MutableStateFlow(null)
    override val newVersion: StateFlow<UpdateRequired?> = MutableStateFlow(null)
    override val online = MutableStateFlow(true)

    override suspend fun refresh() = Unit
}

/** 2026-12-24T18:30:00Z, like the fixtures, and on with the test's own time. */
class FakeClock(private val passed: () -> Long = { 0 }) : ServerClock {
    override fun nowMillis(): Long = NOW + passed()
    override val offsetMillis: StateFlow<Long> = MutableStateFlow(0)
    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    override fun deviceMillis(): Long = nowMillis()

    companion object {
        const val NOW = 1_798_137_000_000L
    }
}

class FakePush(override val isAvailable: Boolean = true, var answer: PushAllowance = PushAllowance.Unasked) : PushSwitch {
    override suspend fun allowance(): PushAllowance = answer

    override suspend fun systemHasAsked() = Unit

    override suspend fun turnOn(): PushOn? = null
}

class FakeAnalytics : Analytics {
    val events = mutableListOf<Pair<String, Map<String, Any?>>>()

    override fun track(name: String, properties: Map<String, Any?>) {
        events += name to properties
    }

    override fun screen(path: String) = Unit

    override fun identify(userRef: String) = Unit

    override fun reset() = Unit
}

/** Notes what was heard and felt. */
class FakeSenses : SoundPlayer, Haptics {
    val sounds = mutableListOf<SoundCue>()
    val haptics = mutableListOf<HapticCue>()

    override fun prepare() = Unit

    override fun play(cue: SoundCue, byOpponent: Boolean) {
        sounds += cue
    }

    override fun perform(cue: HapticCue) {
        haptics += cue
    }
}

/** For pictures: nobody taps there. */
object NoNavigator : Navigator {
    override fun push(route: AppRoute) = Unit
    override fun present(route: AppRoute) = Unit
    override fun replace(route: AppRoute) = Unit
    override fun pop() = Unit
    override fun switchTab(tab: AppTab) = Unit
    override fun showPaywall(reason: PaywallReason) = Unit
    override fun open(link: String): Boolean = true
    override fun openSystemURL(url: String) = Unit
}

object NoOverlays : RcOverlays {
    override fun toast(toast: RcToast) = Unit
    override fun dialog(dialog: RcDialog) = Unit
    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit
    override fun closeSheet() = Unit
    override fun clear() = Unit
}

/** View models run on the clock of the test. */
@OptIn(ExperimentalCoroutinesApi::class)
class MainRule(val dispatcher: TestDispatcher = StandardTestDispatcher()) : TestWatcher() {
    override fun starting(description: Description) = Dispatchers.setMain(dispatcher)

    override fun finished(description: Description) = Dispatchers.resetMain()
}
