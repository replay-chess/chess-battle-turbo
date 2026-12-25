package tech.playchess.replaychess.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.lifecycle.SavedStateHandle
import dagger.Lazy
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.runBlocking
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PreferencesSync
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.PushOn
import tech.playchess.replaychess.core.data.service.PushSwitch
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.account.AccountViewModel
import tech.playchess.replaychess.feature.settings.connected.ConnectedViewModel
import tech.playchess.replaychess.feature.settings.legal.LegalViewModel
import tech.playchess.replaychess.feature.settings.list.SettingsViewModel
import tech.playchess.replaychess.feature.settings.notifications.NotificationsViewModel
import tech.playchess.replaychess.feature.settings.support.BlockedViewModel
import tech.playchess.replaychess.feature.settings.support.ContactViewModel
import tech.playchess.replaychess.feature.settings.support.HelpViewModel
import tech.playchess.replaychess.feature.settings.training.TrainingViewModel
import java.time.Instant
import java.util.Optional

/** Writes down where the screens wanted to go. */
internal class FakeNavigator : Navigator {
    val calls = mutableListOf<Any>()

    override fun push(route: AppRoute) {
        calls += route
    }

    override fun present(route: AppRoute) {
        calls += route
    }

    override fun replace(route: AppRoute) {
        calls += route
    }

    override fun pop() {
        calls += "pop"
    }

    override fun switchTab(tab: AppTab) {
        calls += tab
    }

    override fun showPaywall(reason: PaywallReason) {
        calls += reason
    }

    override fun open(link: String): Boolean {
        calls += link
        return true
    }

    override fun openSystemURL(url: String) {
        calls += url
    }
}

internal class FakeOverlays : RcOverlays {
    val toasts = mutableListOf<RcToast>()
    val dialogs = mutableListOf<RcDialog>()

    override fun toast(toast: RcToast) {
        toasts += toast
    }

    override fun dialog(dialog: RcDialog) {
        dialogs += dialog
    }

    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit

    override fun closeSheet() = Unit

    override fun clear() = Unit
}

internal class FakeSession(state: SessionState = SessionState.SignedOut) : SessionStore {
    override val state = MutableStateFlow(state)
    var refreshes = 0

    override suspend fun refresh() {
        refreshes++
    }

    override suspend fun signOut() {
        state.value = SessionState.SignedOut
    }

    companion object {
        /** The person of a scenario. */
        fun of(api: FixtureApi): FakeSession = FakeSession(SessionState.SignedIn(runBlocking { api.send(MeApi.me()).data }))
    }
}

internal class FakePreferences(start: Preferences = Preferences(), device: DevicePreferences = DevicePreferences()) : PreferencesStore {
    override val preferences = MutableStateFlow(start)
    override val sync = MutableStateFlow(PreferencesSync.Idle)
    override val device = MutableStateFlow(device)

    override fun update(change: (Preferences) -> Preferences) = preferences.update(change)

    override fun updateDevice(change: (DevicePreferences) -> DevicePreferences) = device.update(change)

    override suspend fun refresh() = Unit

    override suspend fun flush() = Unit
}

/** Stands still at the time of the fixtures. */
internal class FrozenClock(var now: Long = Instant.parse("2026-12-24T18:30:00Z").toEpochMilli()) : ServerClock {
    override val offsetMillis = MutableStateFlow(0L)

    override fun nowMillis(): Long = now

    override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit

    override fun deviceMillis(): Long = now
}

internal class FakePush(var allows: PushAllowance = PushAllowance.Allowed, var works: Boolean = true) : PushSwitch {
    override val isAvailable = true

    override suspend fun allowance(): PushAllowance = allows

    override suspend fun systemHasAsked() = Unit

    override suspend fun turnOn(): PushOn? = if (works) PushOn(null) else null
}

/** [answer] to every "Confirm It’s You". */
internal class FakeStepUp(var answer: StepUpAnswer = StepUpAnswer.Confirmed) : StepUp {
    val purposes = mutableListOf<String>()

    override suspend fun confirm(purpose: String): StepUpAnswer {
        purposes += purpose
        return answer
    }
}

/** What the settings use of the app. */
internal class World(
    scenario: String = "member-default",
    val prefs: FakePreferences = FakePreferences(),
    val push: FakePush = FakePush(),
    val stepUp: FakeStepUp = FakeStepUp(),
) {
    val api = FixtureApi(scenario)
    val session = if (scenario == "signed-out") FakeSession() else FakeSession.of(api)
    val clock = FrozenClock()
    val online = MutableStateFlow(true)
    val consents = mutableListOf<Boolean>()
    val navigator = FakeNavigator()
    val overlays = FakeOverlays()
    val returns = LichessReturns("https://site.test")

    /** Lives longer than a page. */
    val app = CoroutineScope(SupervisorJob())
    val lichess = FixtureLichess(returns)
    val security = FixtureAccountSecurity("knightowl@example.com")
    val config = AppConfig(
        siteOrigin = "https://site.test", socketOrigin = "", clerkPublishableKey = "", environment = "dev", versionName = "1.0.0",
        versionCode = 12, storePurchases = true,
    )

    val services: AppServices by lazy {
        val world = this
        mockk<AppServices> {
            every { api } returns world.api
            every { session } returns world.session
            every { prefs } returns world.prefs
            every { push } returns world.push
            every { stepUp } returns world.stepUp
            every { clock } returns world.clock
            every { sounds } returns mockk(relaxed = true)
            every { haptics } returns mockk(relaxed = true)
            every { analytics } returns mockk(relaxed = true)
            every { system } returns mockk { every { online } returns world.online }
            every { outbox } returns mockk { every { results } returns MutableSharedFlow() }
            every { realtime } returns mockk { every { status } returns MutableStateFlow(RealtimeStatus.Live) }
            every { consent } returns mockk {
                every { analyticsAllowed } returns flowOf(null)
                every { choose(any(), any()) } answers { world.consents += firstArg<Boolean>() }
            }
        }
    }

    fun list() = SettingsViewModel(api, session, prefs, config)

    fun connected() = ConnectedViewModel(api, session, clock, config, lichess, returns, SavedStateHandle(), app)

    fun account() = AccountViewModel(api, session, security, clock, { _, _ -> }, Optional.of(Lazy { stepUp }), app)

    fun training() = TrainingViewModel(api, session, clock, app)

    fun notifications() = NotificationsViewModel(api, push, prefs, session, clock, app)

    fun blocked() = BlockedViewModel(api, app)

    fun help() = HelpViewModel(api)

    fun legal(document: LegalDocument) = LegalViewModel(api, document)

    fun contact(route: AppRoute.Contact = AppRoute.Contact()) = ContactViewModel(api, session, config, app, route)
}

/** A screen as in the app: theme, text size, and what the shell provides. */
@Composable
internal fun Stage(world: World, dark: Boolean = false, fontScale: Float = 1f, content: @Composable () -> Unit) = CompositionLocalProvider(
    LocalAppServices provides world.services,
    LocalNavigator provides world.navigator,
    LocalRcOverlays provides world.overlays,
    LocalDensity provides Density(LocalDensity.current.density, fontScale),
) {
    RcTheme(dark = dark) { Box(Modifier.background(RcTheme.colors.bg)) { content() } }
}
