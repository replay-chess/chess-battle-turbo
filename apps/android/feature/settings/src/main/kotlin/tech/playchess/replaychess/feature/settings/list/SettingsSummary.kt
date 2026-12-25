package tech.playchess.replaychess.feature.settings.list

import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AppearancePreferences
import tech.playchess.replaychess.core.data.model.BoardPreferences
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeAccount
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.NotificationPreferences
import tech.playchess.replaychess.core.data.model.PiecePreferences
import tech.playchess.replaychess.core.data.model.PieceShadow
import tech.playchess.replaychess.core.data.model.PlanKey
import tech.playchess.replaychess.core.data.model.SoundPreferences
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.model.TrainPrefs
import tech.playchess.replaychess.feature.settings.ui.Words

/** The second line of each row in the list: what is set now (`apps/web/features/settings/summaries.ts`). */
internal object SettingsSummary {
    fun board(board: BoardPreferences): String = "${board.theme.title} · coordinates ${board.coords.key}"

    fun pieces(pieces: PiecePreferences): String = "ReplayChess · ${if (pieces.shadow == PieceShadow.Flat) "flat" else "classic"}"

    fun sounds(sound: SoundPreferences): String = when {
        sound.volume <= 0 -> "Muted"
        sound.coachVoice -> "Volume ${sound.volume}% · coach voice on"
        else -> "Volume ${sound.volume}%"
    }

    fun appearance(appearance: AppearancePreferences): String = appearance.theme.title

    fun training(prefs: TrainPrefs): String = "${prefs.bankDailyCap} a day · ${prefs.newPerDay} new · ${Words.hour(prefs.releaseHour)}"

    fun notifications(prefs: NotificationPreferences): String {
        // "New tournaments" is not offered yet, so it does not count.
        val shown = with(prefs.channels) { listOf(challenge, tournamentStart, reviewReady, mistakesDue, weeklyProgress, productNews) }
        val push = shown.any { it.push }
        val email = shown.any { it.email }
        return if (push && email) "Push and email" else if (push) "Push only" else if (email) "Email only" else "Off"
    }

    fun account(email: String?): String = if (email.isNullOrEmpty()) "Email, password, your data" else Words.masked(email)

    fun connected(accounts: List<MeAccount>?): String {
        if (accounts == null) return "Chess.com and Lichess"
        val chessCom = accounts.any { it.provider == AccountProvider.ChessCom }
        val lichess = accounts.any { it.provider == AccountProvider.Lichess }
        return if (chessCom && lichess) "Both linked" else if (chessCom) "Chess.com linked" else if (lichess) "Lichess linked" else "Nothing linked"
    }

    fun membership(entitlement: Entitlement?): String = when {
        entitlement == null -> "No membership"
        entitlement.state == MembershipState.Paused -> "Coaching · paused"
        entitlement.state == MembershipState.None || entitlement.state == MembershipState.Lapsed -> "No membership"
        entitlement.state == MembershipState.Unknown && !entitlement.member -> "No membership"
        entitlement.state == MembershipState.Trial || entitlement.trial.active -> "Coaching · trial"
        else -> when (entitlement.planKey) {
            PlanKey.Monthly -> "Coaching · monthly"
            PlanKey.Yearly -> "Coaching · yearly"
            PlanKey.Lifetime -> "Coaching · lifetime"
            PlanKey.Unknown, null -> "Coaching"
        }
    }
}

internal val BoardTheme.title: String
    get() = when (this) {
        BoardTheme.Graphite -> "Graphite"
        BoardTheme.Walnut -> "Walnut"
        BoardTheme.Sage -> "Sage"
        BoardTheme.Contrast -> "High contrast"
    }

internal val BoardTheme.note: String
    get() = when (this) {
        BoardTheme.Graphite -> "ReplayChess default"
        BoardTheme.Walnut -> "Warm, soft contrast"
        BoardTheme.Sage -> "Muted green"
        BoardTheme.Contrast -> "For low vision and glare"
    }

internal val ThemeChoice.title: String
    get() = when (this) {
        ThemeChoice.Light -> "Light"
        ThemeChoice.Dark -> "Dark"
        ThemeChoice.System -> "Match system"
    }
