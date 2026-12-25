package tech.playchess.replaychess.feature.settings.notifications

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.ChannelChoice
import tech.playchess.replaychess.core.data.model.NotificationChannels
import tech.playchess.replaychess.core.data.model.NotificationPreferences
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcSwitch
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.training.TimeZones
import tech.playchess.replaychess.feature.settings.ui.Change
import tech.playchess.replaychess.feature.settings.ui.PreferencesPage
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch
import tech.playchess.replaychess.feature.settings.ui.SettingsWords
import tech.playchess.replaychess.feature.settings.ui.isLargeText
import tech.playchess.replaychess.feature.settings.ui.rowLine

/** What a message can be about. "New tournaments" is not offered: nothing sends it yet. */
internal enum class NotificationTopic(
    val title: String,
    val note: String,
    val get: (NotificationChannels) -> ChannelChoice,
    val set: NotificationChannels.(ChannelChoice) -> NotificationChannels,
) {
    Challenge("Challenges from friends", "When a friend accepts your challenge link", { it.challenge }, { copy(challenge = it) }),
    TournamentStart("Tournament starting", "Five minutes before a tournament you joined", { it.tournamentStart }, { copy(tournamentStart = it) }),
    ReviewReady("Your review is ready", "The coach finished a long game", { it.reviewReady }, { copy(reviewReady = it) }),
    MistakesDue("Mistakes due today", "At your reminder time", { it.mistakesDue }, { copy(mistakesDue = it) }),
    WeeklyProgress("Weekly progress", "Sunday summary of your games", { it.weeklyProgress }, { copy(weeklyProgress = it) }),
    ProductNews("Product news", "New legends and features, about once a month", { it.productNews }, { copy(productNews = it) }),
}

/** `11` section 7. */
@Composable
internal fun NotificationSettings(model: NotificationsViewModel = hiltViewModel()) {
    val services = LocalAppServices.current
    val navigator = LocalNavigator.current
    val context = LocalContext.current
    val state by model.state.collectAsStateWithLifecycle()
    val device by services.prefs.device.collectAsStateWithLifecycle()
    val session by services.session.state.collectAsStateWithLifecycle()
    // Also back from the settings of the system.
    LifecycleResumeEffect(model) {
        model.appeared()
        onPauseOrDispose {}
    }
    val push = NotificationsViewModel.pushOf(state, device, model.hasPush)
    val actions = PushActions(
        onTurnOn = {
            // The system asks once; our own words come first.
            if (state.allowance == PushAllowance.Allowed) model.turnOn() else navigator.present(AppRoute.NotificationPrompt(NotificationEntry.Settings))
        },
        onTurnOff = model::turnOff,
        onTest = model::test,
        onSystemSettings = {
            context.startActivity(
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
            )
        },
    )
    val phoneZone = NotificationsViewModel.askedZone(state.zone, device, services.clock.nowMillis())
    PreferencesPage("Notifications") { prefs, change ->
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            PushBox(push, state, actions)
            val stored = state.zone
            if (phoneZone != null && stored != null) ZoneBox(phoneZone, stored, state.isMovingZone, { model.useZone(phoneZone) }, model::keepZone)
        }
        val topics = NotificationTopic.entries.filter { it != NotificationTopic.TournamentStart || session.me?.flag("tournaments-v3") == true }
        Topics(topics, prefs.notifications.channels, push == PushState.On, hasPush = push != PushState.Missing, change)
        Reminder(prefs, state.zone, change) { navigator.push(AppRoute.SettingsDetail(SettingsSection.Training)) }
    }
}

internal class PushActions(val onTurnOn: () -> Unit, val onTurnOff: () -> Unit, val onTest: () -> Unit, val onSystemSettings: () -> Unit)

private class PushLook(val text: String, val icon: RcIcon, val tint: Color, val ground: Color, val border: Color)

@Composable
private fun PushState.look(): PushLook {
    val colors = RcTheme.colors
    return when (this) {
        PushState.Off -> PushLook(
            "Push is off on this phone. Turn it on to hear when a challenge or tournament starts.", RcIcon.SettingsNotifications, colors.text,
            colors.surface, colors.borderStrong,
        )
        PushState.On -> PushLook(
            "Push is on for this phone. Other devices keep their own setting.", RcIcon.StatusGood, colors.good, colors.goodBackground,
            colors.goodBorder,
        )
        PushState.Blocked -> PushLook(
            "Notifications are off for ReplayChess in your phone’s settings. Email still works.", RcIcon.StatusWarn, colors.warn,
            colors.warnBackground, colors.warnBorder,
        )
        PushState.Failed -> PushLook(
            "Push couldn’t be turned on. Try again in a moment. Email still works.", RcIcon.StatusWarn, colors.warn, colors.warnBackground,
            colors.warnBorder,
        )
        PushState.Missing -> PushLook(
            "This phone can’t receive push messages from ReplayChess. Email works.", RcIcon.Info, colors.text, colors.surface, colors.borderStrong,
        )
    }
}

@Composable
internal fun PushBox(push: PushState, state: NotificationsState, actions: PushActions) {
    val look = push.look()
    Column(
        Modifier.testTag("push-$push").fillMaxWidth().background(look.ground).border(RcStroke.hairline, look.border).padding(RcSpacing.s12),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap)) {
            RcIconImage(look.icon, tint = look.tint)
            RcText(look.text, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = RcTheme.colors.text)
        }
        if (push != PushState.Missing) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                when (push) {
                    PushState.Off -> RcButton(
                        "Enable Push", actions.onTurnOn, Modifier.testTag("push-enable"), loading = state.isTurningOn, loadingLabel = "One moment…",
                    )
                    PushState.Failed -> RcButton("Try Again", actions.onTurnOn, loading = state.isTurningOn, loadingLabel = "One moment…")
                    PushState.On -> {
                        RcButton(
                            "Send a Test", actions.onTest, Modifier.testTag("push-test"), RcButtonVariant.Secondary, loading = state.isTesting,
                            loadingLabel = "Sending…",
                        )
                        RcButton("Turn Off", actions.onTurnOff, Modifier.testTag("push-disable"), RcButtonVariant.Text)
                    }
                    PushState.Blocked -> RcButton("Open Settings", actions.onSystemSettings, variant = RcButtonVariant.Secondary)
                    PushState.Missing -> Unit
                }
            }
        }
        state.testNote?.let {
            RcText(it, RcTextRole.Ui, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = RcTheme.colors.textSoft)
        }
    }
}

@Composable
internal fun ZoneBox(phone: String, stored: String, isMoving: Boolean, onUse: () -> Unit, onKeep: () -> Unit) = Column(
    Modifier.testTag("zone-question").fillMaxWidth().border(RcStroke.hairline, RcTheme.colors.border).padding(RcSpacing.s12),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
) {
    RcText(
        "Your phone is in ${TimeZones.city(phone)} time. Reminders use ${TimeZones.city(stored)} time.", RcTextRole.ButtonSecondary,
        color = RcTheme.colors.text,
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton("Use ${TimeZones.city(phone)}", onUse, variant = RcButtonVariant.Secondary, loading = isMoving)
        RcButton("Keep ${TimeZones.city(stored)}", onKeep, variant = RcButtonVariant.Text)
    }
}

private val SwitchColumn: Dp = 60.dp

/** What about, and how. [canPush] false: the push switches rest until this phone gets messages. */
@Composable
private fun Topics(topics: List<NotificationTopic>, channels: NotificationChannels, canPush: Boolean, hasPush: Boolean, change: Change) = Column {
    val large = isLargeText
    Row(Modifier.padding(bottom = RcSpacing.s4), verticalAlignment = Alignment.CenterVertically) {
        RcOverline("Notify me about", Modifier.weight(1f))
        if (!large) {
            // Each switch says its own name.
            listOf("Push", "Email").forEach { name ->
                Box(Modifier.width(SwitchColumn).clearAndSetSemantics {}, contentAlignment = Alignment.Center) { RcOverline(name, heading = false) }
            }
        }
    }
    topics.forEach { topic ->
        val choice = topic.get(channels)
        val set: (ChannelChoice) -> Unit = { new ->
            change { it.copy(notifications = it.notifications.copy(channels = topic.set(it.notifications.channels, new))) }
        }
        val setPush: (Boolean) -> Unit = { set(choice.copy(push = it)) }
        val setEmail: (Boolean) -> Unit = { set(choice.copy(email = it)) }
        val last = topic == topics.last()
        if (large) {
            Column(Modifier.fillMaxWidth().rowLine(last).padding(vertical = RcSpacing.s12)) {
                SettingsWords(topic.title, note = topic.note)
                if (hasPush) LabelledSwitch("Push", "${topic.title} by push", canPush && choice.push, canPush, setPush)
                LabelledSwitch("Email", "${topic.title} by email", choice.email, true, setEmail)
            }
        } else {
            Row(
                Modifier.fillMaxWidth().rowLine(last).heightIn(min = RcSize.rowSwitch).padding(vertical = RcSpacing.s8),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SettingsWords(topic.title, Modifier.weight(1f), topic.note)
                SwitchCell("${topic.title} by push", canPush && choice.push, canPush, setPush)
                SwitchCell("${topic.title} by email", choice.email, true, setEmail)
            }
        }
    }
}

@Composable
private fun SwitchCell(label: String, on: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) =
    Box(Modifier.width(SwitchColumn), contentAlignment = Alignment.Center) { RcSwitch(on, onChange, label, enabled = enabled) }

@Composable
private fun LabelledSwitch(name: String, label: String, on: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) =
    Row(Modifier.fillMaxWidth().heightIn(min = RcSize.touchTarget), verticalAlignment = Alignment.CenterVertically) {
        RcText(name, RcTextRole.Body, Modifier.weight(1f).clearAndSetSemantics {}, color = RcTheme.colors.text)
        RcSwitch(on, onChange, label, enabled = enabled)
    }

@Composable
private fun Reminder(prefs: Preferences, zone: String?, change: Change, onZone: () -> Unit) {
    val notifications = prefs.notifications
    val set: ((NotificationPreferences) -> NotificationPreferences) -> Unit = { edit -> change { it.copy(notifications = edit(it.notifications)) } }
    SettingsGroup("Daily training reminder") {
        SettingsRow("Remind me at", note = "Only when you have mistakes due", last = zone != null) {
            RcSelect(
                NotificationsViewModel.times(notifications.reminderTime).map { RcOption(it, it) }, notifications.reminderTime,
                { time -> set { it.copy(reminderTime = time) } }, "Remind me at", Modifier.widthIn(min = 112.dp, max = 160.dp),
            )
        }
        if (zone != null) {
            Row(
                Modifier.fillMaxWidth().rowLine(last = false), Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterVertically,
            ) {
                RcText("In ${TimeZones.city(zone)} time", RcTextRole.Ui, color = RcTheme.colors.textSoft)
                RcButton("Change", onZone, variant = RcButtonVariant.Text, description = "Change your time zone")
            }
        }
        SettingsSwitch(
            "Quiet hours", notifications.quietHours.enabled, { on -> set { it.copy(quietHours = it.quietHours.copy(enabled = on)) } },
            note = with(notifications.quietHours) { "$start to $end, nothing but tournament starts" }, last = true,
        )
    }
}
