package tech.playchess.replaychess.shell

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.AppearancePreferences
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.UserRole
import tech.playchess.replaychess.core.data.service.SessionEnd
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.UpdateRequired
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.navigation.Gate

/** What the shell shows around the screens. */
@Immutable
data class ShellState(
    val session: SessionState = SessionState.Loading,
    /** Not null while nobody is signed in because the last session ended by itself. */
    val ended: SessionEnd? = null,
    /** The phone has had no network for a second. */
    val isOffline: Boolean = false,
    val server: ServerState = ServerState(),
    val device: DevicePreferences = DevicePreferences(),
    /** Nobody has answered the question about analytics, neither on this phone nor for this account elsewhere. */
    val asksAnalytics: Boolean = false,
    val appearance: AppearancePreferences = AppearancePreferences(),
    /** For every board of the app. */
    val board: BoardStyle = BoardStyle(),
) {
    val user: MeUser? get() = session.me?.user

    /** The session is still read: the splash screen stays. */
    val isLoading: Boolean get() = session == SessionState.Loading

    /** Only while the weakness profile is switched on; cards that are due get no dot (`useTrainDot.ts`). */
    val trainDot: Boolean get() = session.me?.let { it.flag("weakness") && it.badges?.weaknessReady == true } == true
}

@Immutable
data class ServerState(
    val notice: SystemNotice? = null,
    /** This version is refused. */
    val updateRequired: UpdateRequired? = null,
    val newVersion: UpdateRequired? = null,
    /** The person went past the maintenance page of this notice, to what works without the server. */
    val passedNotice: String? = null,
)

/** What hides every screen, because none of them can work now. */
sealed interface Cover {
    /** The same picture as the splash screen. */
    data object Launch : Cover

    /** The server refuses this version. [storeUrl] null: the app's own page in the store. */
    data class Update(val storeUrl: String?) : Cover

    data class Maintenance(val notice: SystemNotice) : Cover

    /** Signed in, but the account could never be loaded on this phone. */
    data class NoAccount(val error: ApiError) : Cover
}

/**
 * @param isDecided the app has known once who is there. After that the sign-in screen stays while a new account is loaded
 * @param showsGame nothing hides a running game, except a server that does not answer this version any more
 */
internal fun ShellState.cover(isDecided: Boolean, showsGame: Boolean): Cover? {
    val notice = server.notice
    val session = session
    return when {
        server.updateRequired != null -> Cover.Update(server.updateRequired.storeUrl)
        session == SessionState.Loading -> Cover.Launch
        showsGame -> null
        notice != null && notice.closesApp && notice.id != server.passedNotice && user?.role != UserRole.Admin -> Cover.Maintenance(notice)
        session !is SessionState.Connecting -> null
        session.error != null -> Cover.NoAccount(session.error!!)
        !isDecided -> Cover.Launch
        else -> null
    }
}

/** Null while it is not known: nothing moves. */
internal fun gateOf(session: SessionState, device: DevicePreferences): Gate? = when (session) {
    SessionState.Loading, is SessionState.Connecting -> null
    SessionState.SignedOut -> Gate.SignedOut
    is SessionState.SignedIn -> {
        val me = session.me
        // "Not Now" on the plan step opens the app too (ruling R22).
        val isDone = me.user.onboarded || me.onboarding?.done == true || me.user.ref in device.planDeclinedBy
        if (isDone) Gate.Open else Gate.Onboarding
    }
}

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
