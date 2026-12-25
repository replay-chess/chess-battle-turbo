package tech.playchess.replaychess.shell

import android.os.Bundle
import androidx.compose.runtime.mutableStateSetOf
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.data.model.AppearancePreferences
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.UserRole
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import tech.playchess.replaychess.core.realtime.user.UserToast
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.Gate
import javax.inject.Inject

/** What the shell shows around the screens. */
data class ShellState(
    /** The session is being read: the splash screen stays. */
    val loading: Boolean = true,
    val user: MeUser? = null,
    val signedIn: Boolean = false,
    /** Instead of all screens. */
    val cover: Cover? = null,
    val notice: SystemNotice? = null,
    val newVersion: UpdateRequired? = null,
    val badges: Badges = Badges(),
    val appearance: AppearancePreferences = AppearancePreferences(),
    /** For every board of the app. */
    val board: BoardStyle = BoardStyle(),
)

internal fun Preferences.boardStyle(): BoardStyle = BoardStyle.of(
    theme = board.theme.key,
    coordinates = board.coords.key,
    lastMove = board.lastMove,
    legalMoves = board.legalMoves,
    input = board.input.key,
    autoQueen = board.autoQueen,
    tapConfirm = board.tapConfirm,
    pieceSize = pieces.size.key,
    pieceShadow = pieces.shadow.key,
    pieceAnimation = pieces.animation.key,
    dimInDark = appearance.dimBoardInDark,
)

/** Lives as long as the window: the stacks survive a rotation here and the end of the process in [SavedStateHandle]. */
@HiltViewModel
class ShellViewModel @Inject constructor(
    saved: SavedStateHandle,
    links: RouteParser,
    val services: AppServices,
    val screens: ScreenRegistry,
    /** Asking for them opens the socket and keeps it open while somebody is signed in and the app is on the screen. */
    private val events: UserEvents,
    private val openScreen: OpenScreen,
) : ViewModel() {
    val navigator = AppNavigator(links, saved.get<Bundle>(KEY_STACKS)?.getString(KEY_STACKS))

    /** Messages about what happened elsewhere, for the toast. */
    val messages: SharedFlow<UserToast> get() = events.toasts

    /** Notices that were closed, until the app starts again. */
    val closedNotices: MutableSet<String> = mutableStateSetOf()

    private val covers: Flow<Cover?> = combine(
        services.session.state,
        services.system.notice,
        services.system.updateRequired,
        services.realtime.status,
    ) { session, notice, update, socket ->
        val isAdmin = session.me?.user?.role == UserRole.Admin
        when {
            update != null || socket == RealtimeStatus.UpgradeRequired -> Cover.Update(update?.storeUrl)
            notice != null && notice.closesApp && !isAdmin -> Cover.Maintenance(notice)
            session is SessionState.Connecting && session.error != null -> Cover.NoAccount
            else -> null
        }
    }

    val state: StateFlow<ShellState> = combine(
        services.session.state,
        services.prefs.preferences,
        covers,
        services.system.notice,
        services.system.newVersion,
    ) { session, preferences, cover, notice, newVersion ->
        ShellState(
            loading = session == SessionState.Loading,
            user = session.me?.user,
            signedIn = session is SessionState.SignedIn || session is SessionState.Connecting,
            cover = cover,
            notice = notice,
            newVersion = newVersion,
            badges = session.me?.badges ?: Badges(),
            appearance = preferences.appearance,
            board = preferences.boardStyle(),
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ShellState())

    init {
        saved.setSavedStateProvider(KEY_STACKS) { Bundle().apply { putString(KEY_STACKS, navigator.save()) } }
        viewModelScope.launch {
            combine(services.session.state, services.prefs.device, ::gateOf).collect { gate -> gate?.let(navigator::moveGate) }
        }
        // Events were lost, or the name and the picture in the bar have changed.
        viewModelScope.launch {
            merge(events.resync, events.of<UserEvent.ProfileUpdated>()).collect { services.session.refresh() }
        }
    }

    /** The window is on the screen, or not any more. */
    fun onVisible(visible: Boolean) {
        if (visible) openScreen.show { navigator.sheet ?: navigator.current.route } else openScreen.hide()
    }

    fun signOut() {
        viewModelScope.launch { services.session.signOut() }
    }

    private companion object {
        const val KEY_STACKS = "stacks"

    }
}

/** Null while it is not known: nothing moves. */
internal fun gateOf(session: SessionState, device: DevicePreferences): Gate? = when (session) {
    SessionState.Loading -> null
    SessionState.SignedOut -> Gate.SignedOut
    is SessionState.Connecting -> Gate.Open
    is SessionState.SignedIn -> {
        val me = session.me
        // "Not Now" on the plan step opens the app too (ruling R22).
        val isDone = me.user.onboarded || me.onboarding?.done == true || me.user.ref in device.planDeclinedBy
        if (isDone) Gate.Open else Gate.Onboarding
    }
}
