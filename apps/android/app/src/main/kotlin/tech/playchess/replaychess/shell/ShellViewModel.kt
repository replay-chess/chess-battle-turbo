package tech.playchess.replaychess.shell

import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import tech.playchess.replaychess.BuildConfig
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.core.realtime.user.UserToast
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.Gate
import tech.playchess.replaychess.navigation.screenPath
import tech.playchess.replaychess.shell.panel.NotificationRules
import javax.inject.Inject

/** Lives as long as the window: the stacks survive a rotation here and the end of the process in [SavedStateHandle]. */
@HiltViewModel
class ShellViewModel @Inject constructor(
    saved: SavedStateHandle,
    links: RouteParser,
    val services: AppServices,
    val screens: ScreenRegistry,
    val config: AppConfig,
    /** Asking for them opens the socket and keeps it open while somebody is signed in and the app is on the screen. */
    private val events: UserEvents,
    private val openScreen: OpenScreen,
) : ViewModel() {
    val navigator = AppNavigator(links, saved.get<Bundle>(KEY_STACKS)?.getString(KEY_STACKS))

    /** Messages about what happened elsewhere, for the toast. */
    val messages: SharedFlow<UserToast> get() = events.toasts

    /** What was not sent yet goes out first, so it can take some seconds. */
    var isSigningOut: Boolean by mutableStateOf(false)
        private set

    private val passedNotice = MutableStateFlow<String?>(null)

    /** Not for a moment without a network between Wi-Fi and the mobile one. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private val isOffline: Flow<Boolean> = services.system.online.mapLatest { online ->
        if (!online) delay(OFFLINE_AFTER_MILLIS)
        !online
    }.onStart { emit(false) }.distinctUntilChanged()

    private val server: Flow<ServerState> = combine(
        services.system.notice,
        services.system.updateRequired,
        services.system.newVersion,
        services.realtime.status,
        passedNotice,
    ) { notice, update, newer, socket, passed ->
        val refused = update ?: UpdateRequired(null, null).takeIf { socket == RealtimeStatus.UpgradeRequired }
        ServerState(notice, refused, newer, passed)
    }

    val state: StateFlow<ShellState> = combine(
        combine(services.session.state, services.session.ended, ::Pair),
        services.prefs.preferences,
        combine(services.prefs.device, services.consent.isAccountRead, ::Pair),
        server,
        isOffline,
    ) { (session, ended), preferences, (device, isAccountRead), server, isOffline ->
        ShellState(
            session, ended, isOffline, server, device,
            asksAnalytics = isAccountRead && device.consentAnsweredAt == null,
            appearance = preferences.appearance,
            board = preferences.boardStyle(),
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ShellState())

    init {
        saved.setSavedStateProvider(KEY_STACKS) { Bundle().apply { putString(KEY_STACKS, navigator.save()) } }
        viewModelScope.launch {
            combine(services.session.state, services.prefs.device, ::Pair).collect { (session, device) ->
                val gate = gateOf(session, device) ?: return@collect
                if (gate == Gate.SignedOut) services.session.ended.value?.let { navigator.keepPlace(it.userRef) }
                navigator.moveGate(gate, session.me?.user?.ref)
            }
        }
        // Events were lost, or the name and the picture in the bar have changed.
        viewModelScope.launch {
            merge(events.resync, events.of<UserEvent.ProfileUpdated>()).collect { services.session.refresh() }
        }
        viewModelScope.launch { navigator.questions.collect(::consider) }
        viewModelScope.launch {
            snapshotFlow { (navigator.sheet ?: navigator.current.route).takeIf { navigator.decided } }.distinctUntilChanged()
                .collect { route -> route?.let { services.analytics.screen(it.screenPath) } }
        }
    }

    /** The window is on the screen, or not any more. */
    fun onVisible(visible: Boolean) {
        if (visible) openScreen.show { navigator.sheet ?: navigator.current.route } else openScreen.hide()
    }

    /** A tap on the bar, the rail or a key for the tab. */
    fun selectTab(tab: AppTab) {
        if (tab != navigator.tab) services.haptics.perform(HapticCue.Select)
        navigator.switchTab(tab)
    }

    fun signOut() {
        if (isSigningOut) return
        isSigningOut = true
        viewModelScope.launch {
            services.session.signOut()
            isSigningOut = false
        }
    }

    /** @param keepsPlace false: somebody else signs in, and starts at Home */
    fun closeEndedSession(keepsPlace: Boolean) {
        // Home has no name on the sign-in screen, and the first page there is the welcome of a new person.
        if (!keepsPlace) navigator.forgetPlace() else if (navigator.placeRoute == null) navigator.push(AppRoute.SignIn(AppRoute.Home.webPath))
        services.session.forgetEnd()
    }

    /** From the maintenance page to something that works without the server. */
    fun passMaintenance(notice: SystemNotice, route: AppRoute) {
        passedNotice.value = notice.id
        navigator.show(route)
    }

    /** [url] null: the page of this app. */
    fun openStore(url: String?) = navigator.openSystemURL(url ?: (STORE_PAGE + BuildConfig.APPLICATION_ID))

    fun closeNotice(key: String) = services.prefs.updateDevice { it.copy(closedNotices = (it.closedNotices - key + key).takeLast(NOTICES_KEPT)) }

    fun closeNewVersion(version: UpdateRequired) = services.prefs.updateDevice { it.copy(closedVersion = version.minVersion) }

    private suspend fun consider(question: AppRoute.NotificationPrompt) {
        val push = services.push
        val isRight = push.isAvailable &&
            NotificationRules.allows(question.entry, push.allowance(), services.prefs.device.value, services.clock.nowMillis())
        if (isRight && navigator.ask(question) && NotificationRules.comesOnce(question.entry)) {
            services.prefs.updateDevice { it.copy(notificationPromptShown = true) }
        }
    }

    private companion object {
        const val KEY_STACKS = "stacks"
        const val STORE_PAGE = "https://play.google.com/store/apps/details?id="
        const val OFFLINE_AFTER_MILLIS = 1_000L
        const val NOTICES_KEPT = 8
    }
}
