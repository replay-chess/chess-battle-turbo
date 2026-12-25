package tech.playchess.replaychess.feature.settings.training

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSheetHeight
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.rowLine
import java.time.Instant
import java.util.TimeZone

/** The zone of the plan, a search for another one, and the phone's own with one tap. */
@Composable
internal fun TimeZoneRow(selected: String, onSelect: (String) -> Unit, phoneZone: String = TimeZone.getDefault().id) {
    var isOpen by remember { mutableStateOf(false) }
    var isClosing by remember { mutableStateOf(false) }
    val now = Instant.ofEpochMilli(LocalAppServices.current.clock.nowMillis())
    Column(Modifier.fillMaxWidth()) {
        SettingsRow("Time zone", note = "Used for your daily batch, streak and reminders.", last = true) {
            RcButton(
                TimeZones.city(selected),
                {
                    isClosing = false
                    isOpen = true
                },
                Modifier.testTag("time-zone"), RcButtonVariant.Secondary, trailingIcon = RcIcon.Disclosure,
                description = "Time zone, ${TimeZones.city(selected)}",
            )
        }
        if (!TimeZones.isSameClock(phoneZone, selected, now)) {
            RcButton("Use This Phone’s Zone (${TimeZones.city(phoneZone)})", { onSelect(phoneZone) }, variant = RcButtonVariant.Text)
        }
    }
    if (isOpen) {
        RcSheet(
            onDismiss = { isOpen = false }, title = "Time zone", height = RcSheetHeight.Ninety, scrolls = false, open = !isClosing,
            onGone = { isOpen = false },
        ) {
            ZoneList(selected, now) {
                onSelect(it)
                isClosing = true
            }
        }
    }
}

@Composable
internal fun ZoneList(selected: String, now: Instant, onChoose: (String) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    val typed = rememberTextFieldState()
    val zones by produceState(emptyList<TimeZones.Zone>()) { value = withContext(Dispatchers.Default) { TimeZones.all(now) } }
    val query = typed.text.toString()
    val found = remember(query, zones) { TimeZones.search(query, zones) }
    RcSearchField(typed, "City or UTC offset", Modifier.testTag("zone-search"))
    if (found.isEmpty() && zones.isNotEmpty()) {
        RcText("No time zone matches “$query”.", RcTextRole.Body, Modifier.padding(vertical = RcSpacing.s16), color = RcTheme.colors.textSoft)
    }
    LazyColumn(Modifier.weight(1f)) {
        items(found, key = TimeZones.Zone::id) { zone ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .rowLine(last = zone == found.last())
                    .clickable(role = Role.RadioButton) { onChoose(zone.id) }
                    .semantics { this.selected = zone.id == selected }
                    .heightIn(min = RcSize.rowSettings)
                    .padding(vertical = RcSpacing.s8),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    RcText(zone.city, RcTextRole.Body, color = RcTheme.colors.text)
                    RcText("${zone.region} · ${zone.offset}", RcTextRole.Ui, color = RcTheme.colors.textSoft)
                }
                if (zone.id == selected) RcIconImage(RcIcon.Selected, tint = RcTheme.colors.text)
            }
        }
    }
}
