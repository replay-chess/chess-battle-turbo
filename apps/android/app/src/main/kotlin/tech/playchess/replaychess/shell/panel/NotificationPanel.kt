package tech.playchess.replaychess.shell.panel

import android.Manifest
import android.app.Activity
import android.os.Build
import android.os.SystemClock
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.NotificationChannels
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.push.PushChannel
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconDisc
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcBrand
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.Panel
import tech.playchess.replaychess.shell.cover.SystemArt
import java.time.Instant
import java.time.ZoneId

/** Faster than anybody can read the question of the system and answer it. */
private const val NOT_ASKED_MILLIS = 400L

/**
 * The app's own question before the one of the system (`11` section 7.3). The system asks only once or twice in the life of an
 * installation, so nothing else in the app may lead to its question.
 */
@Composable
internal fun NotificationPanel() {
    val services = LocalAppServices.current
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val activity = LocalActivity.current
    val scope = rememberCoroutineScope()

    /** Null until it is read, which takes a moment. */
    var isBlocked by remember { mutableStateOf<Boolean?>(null) }
    var isWaiting by remember { mutableStateOf(false) }
    var hasFailed by remember { mutableStateOf(false) }
    var askedAt by rememberSaveable { mutableLongStateOf(0) }
    var reminder by rememberSaveable { mutableStateOf(true) }
    var challenges by rememberSaveable { mutableStateOf(true) }
    var tournaments by rememberSaveable { mutableStateOf(true) }
    val session by services.session.state.collectAsStateWithLifecycle()
    val hasTournaments = session.me?.flag("tournaments-v3") == true
    val preferences by services.prefs.preferences.collectAsStateWithLifecycle()
    val time = preferences.notifications.reminderTime

    fun turnOn() {
        isWaiting = true
        hasFailed = false
        scope.launch {
            val on = services.push.turnOn()
            isWaiting = false
            if (on == null) {
                hasFailed = true
                return@launch
            }
            services.prefs.update { prefs ->
                val channels = prefs.notifications.channels.with(reminder, challenges, tournaments.takeIf { hasTournaments })
                prefs.copy(notifications = prefs.notifications.copy(channels = channels))
            }
            val now = Instant.ofEpochMilli(services.clock.nowMillis())
            val text = NotificationRules.confirmation(on.nextReminderAt.takeIf { reminder }, now, ZoneId.systemDefault())
            overlays.toast(
                RcToast(text, RcToastKind.Success, actionLabel = "Change", id = "reminders", millis = RcToastKind.Achievement.millis) {
                    navigator.push(AppRoute.SettingsDetail(SettingsSection.Notifications))
                },
            )
            navigator.pop()
        }
    }

    // The system can ask again after the first no, and it never says how often it still will.
    fun systemStillAsks() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && activity?.mayExplain() == true

    val question = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { isGranted ->
        scope.launch {
            when {
                isGranted -> {
                    services.push.systemHasAsked()
                    turnOn()
                }
                // Not an answer: the person tapped beside the question of the system. It can come again. An answer that needs
                // no time comes from a system that does not ask any more, because it was told no in the settings of the phone.
                !systemStillAsks() && SystemClock.elapsedRealtime() - askedAt > NOT_ASKED_MILLIS &&
                    services.push.allowance() == PushAllowance.Unasked -> isWaiting = false
                else -> {
                    services.push.systemHasAsked()
                    isWaiting = false
                    isBlocked = true
                }
            }
        }
    }
    LifecycleResumeEffect(services) {
        scope.launch {
            val allowance = services.push.allowance()
            val wasBlocked = isBlocked == true
            // While the system's question is open its answer decides.
            if (isWaiting) return@launch
            isBlocked = allowance == PushAllowance.Blocked && (wasBlocked || !systemStillAsks())
            // Switched on in the settings of the phone while this waited.
            if (wasBlocked && allowance == PushAllowance.Allowed) turnOn()
        }
        onPauseOrDispose {}
    }

    Panel(gap = RcSpacing.s12, side = 0.dp) {
        when (isBlocked) {
            null -> Unit
            true -> Blocked(onClose = navigator::pop, onSettings = { activity?.let { it.startActivity(PushChannel.systemSettings(it)) } })
            false -> {
                Question(time)
                Column {
                    RcSwitchRow("Daily training reminder", reminder, { reminder = it }, note = "Every day at $time", enabled = !isWaiting)
                    RcSwitchRow(
                        "Challenges from friends", challenges, { challenges = it },
                        note = "When someone sends you a link", enabled = !isWaiting, last = !hasTournaments,
                    )
                    if (hasTournaments) {
                        RcSwitchRow(
                            "Tournament starts", tournaments, { tournaments = it },
                            note = "5 minutes before an event you joined", enabled = !isWaiting, last = true,
                        )
                    }
                }
                Column(Margin, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    if (hasFailed) {
                        RcText(
                            "Push couldn’t be turned on. Try again in a moment.",
                            RcTextRole.Ui,
                            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                            color = RcTheme.colors.bad,
                        )
                    }
                    RcButtonPair(
                        first = {
                            RcButton("Not Now", {
                                services.prefs.updateDevice { NotificationRules.afterNotNow(it, services.clock.nowMillis()) }
                                navigator.pop()
                            }, it, variant = RcButtonVariant.Secondary, enabled = !isWaiting)
                        },
                        second = {
                            RcButton("Turn On", {
                                scope.launch {
                                    if (services.push.allowance() == PushAllowance.Allowed || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                                        turnOn()
                                    } else {
                                        isWaiting = true
                                        hasFailed = false
                                        askedAt = SystemClock.elapsedRealtime()
                                        question.launch(Manifest.permission.POST_NOTIFICATIONS)
                                    }
                                }
                            }, it, loading = isWaiting)
                        },
                    )
                }
            }
        }
    }
}

private val Margin = Modifier.padding(horizontal = RcSpacing.sheetPadding)

private fun Activity.mayExplain(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)

/** @param tournaments null: this server has none, so the choice stays as it was */
private fun NotificationChannels.with(reminder: Boolean, challenges: Boolean, tournaments: Boolean?): NotificationChannels = copy(
    mistakesDue = mistakesDue.copy(push = reminder),
    challenge = challenge.copy(push = challenges),
    tournamentStart = if (tournaments == null) tournamentStart else tournamentStart.copy(push = tournaments),
)

@Composable
private fun Question(reminderTime: String) = Column(Margin, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    val colors = RcTheme.colors
    if (RcArt.NotifPermission.isAvailable) SystemArt(RcArt.NotifPermission) else RcIconDisc(RcIcon.SettingsNotifications)
    RcText("Get a Nudge When Mistakes Are Due", RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
    RcText(
        "One reminder a day at most, plus the things you pick. Your phone asks for permission next.",
        RcTextRole.Body,
        color = colors.textSoft,
    )
    // What such a notification looks like.
    Row(
        Modifier
            .fillMaxWidth()
            .background(colors.fill)
            .border(RcStroke.hairline, colors.border)
            .padding(RcSpacing.cardPaddingCompact)
            .clearAndSetSemantics { contentDescription = "Example: 6 mistakes are due. About 4 minutes." },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(RcBrand.Small.res(colors.isDark)), null, Modifier.size(RcSize.brandRail), colors.text)
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText("ReplayChess · $reminderTime", RcTextRole.UiStrong, color = colors.text)
            RcText("6 mistakes are due. About 4 minutes.", RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
private fun Blocked(onClose: () -> Unit, onSettings: () -> Unit) = Column(Margin, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    val colors = RcTheme.colors
    RcIconDisc(RcIcon.SettingsNotifications)
    RcText("Notifications Are Blocked", RcTextRole.Heading, Modifier.semantics { heading() }, color = colors.text)
    RcText(
        "Your phone blocks notifications from ReplayChess. Allow them in Settings, then come back. Everything else works without them.",
        RcTextRole.Body,
        color = colors.textSoft,
    )
    RcButtonPair(
        first = { RcButton("Done", onClose, it, variant = RcButtonVariant.Secondary) },
        second = { RcButton("Open Settings", onSettings, it) },
    )
}
