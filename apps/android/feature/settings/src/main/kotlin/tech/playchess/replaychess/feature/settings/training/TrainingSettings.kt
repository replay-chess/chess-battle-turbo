package tech.playchess.replaychess.feature.settings.training

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.TrainPrefs
import tech.playchess.replaychess.core.data.model.WeaknessTimeClass
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.MemberGate
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcMemberGate
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcSelect
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.SavedMark
import tech.playchess.replaychess.feature.settings.ui.SettingsChoice
import tech.playchess.replaychess.feature.settings.ui.SettingsGroup
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.SettingsRow
import tech.playchess.replaychess.feature.settings.ui.SettingsSwitch
import tech.playchess.replaychess.feature.settings.ui.SettingsWords
import tech.playchess.replaychess.feature.settings.ui.Words
import tech.playchess.replaychess.feature.settings.ui.rememberServerNow

/** `11` section 5.6. Training belongs to the membership; without one the page says so. */
@Composable
internal fun TrainingSettings() {
    val services = LocalAppServices.current
    val session by services.session.state.collectAsStateWithLifecycle()
    val entitlement = session.entitlement
    if (entitlement != null && !entitlement.entitled) return TrainingGate(entitlement)
    val model = hiltViewModel<TrainingViewModel>()
    val state by model.state.collectAsStateWithLifecycle()
    val online by services.system.online.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    LaunchedEffect(model, online) { if (online || state.plan == null) model.load() }
    LaunchedEffect(model) { model.problems.collect { overlays.toast(RcToast(it, RcToastKind.Error)) } }
    TrainingContent(state, model::change, model::toggle, model::setMonths, model::recompute, model::load)
}

@Composable
private fun TrainingGate(entitlement: Entitlement) = SettingsPage("Training") {
    val navigator = LocalNavigator.current
    val reason: PaywallReason = entitlement.paywallReason
    val gate = MemberGate.of(reason, "Your daily plan brings back the mistakes from your own games until you stop making them.", "training")
    RcMemberGate(gate.title, gate.message, gate.button, { navigator.showPaywall(reason) }, Modifier.testTag("training-gate"))
}

@Composable
internal fun TrainingContent(
    state: TrainingState,
    onChange: ((TrainPrefs) -> TrainPrefs) -> Unit,
    onSpeed: (WeaknessTimeClass) -> Unit,
    onMonths: (Int) -> Unit,
    onUpdate: () -> Unit,
    onRetry: () -> Unit,
) = SettingsPage("Training", Modifier.testTag("training"), actions = { SavedMark(state.showsSaved) }) {
    val plan = state.plan
    val error = state.error
    when {
        plan != null -> {
            Plan(plan, state.capProblem, onChange)
            state.scope?.let { Scope(it, onSpeed, onMonths, onUpdate) }
        }
        error != null -> {
            val failure = LoadFailure.of(error, "your training plan")
            RcLoadFailure(
                failure.title, failure.message, isOffline = failure.isOffline, waitSeconds = failure.waitSeconds, loading = state.isLoading,
                onRetry = onRetry,
            )
        }
        else -> RcSkeletonRegion {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) { repeat(6) { RcSkeleton(Modifier.fillMaxWidth().height(64.dp)) } }
        }
    }
}

@Composable
private fun Plan(plan: TrainPrefs, capProblem: String?, onChange: ((TrainPrefs) -> TrainPrefs) -> Unit) = SettingsGroup("Daily Mistake Bank") {
    SettingsChoice(
        "Positions per day", numbers(TrainingViewModel.CAPS, plan.bankDailyCap), plan.bankDailyCap,
        { count -> onChange { it.copy(bankDailyCap = count) } }, note = "How many saved mistakes your daily session asks for.",
    )
    SettingsChoice(
        "New positions per day", numbers(TrainingViewModel.NEW_COUNTS, plan.newPerDay), plan.newPerDay,
        { count -> onChange { it.copy(newPerDay = count) } }, note = "New mistakes join slowly so reviews don’t pile up.",
    )
    if (capProblem != null) {
        RcText(
            capProblem, RcTextRole.Ui, Modifier.padding(vertical = RcSpacing.s8).semantics { liveRegion = LiveRegionMode.Polite },
            color = RcTheme.colors.bad,
        )
    }
    Hour(
        "New batch arrives at", "Cards that are due tomorrow become available at this time.", TrainingViewModel.RELEASE_HOURS, plan.releaseHour,
    ) { hour -> onChange { it.copy(releaseHour = hour) } }
    Hour(
        "Your day starts at", "Practice after midnight counts for the previous day until then.", TrainingViewModel.DAY_STARTS, plan.dayStartHour,
    ) { hour -> onChange { it.copy(dayStartHour = hour) } }
    SettingsSwitch(
        "Grade for me", plan.autoGrade, { on -> onChange { it.copy(autoGrade = on) } },
        note = "Applies the suggested grade after each puzzle. You can still change it.",
    )
    TimeZoneRow(plan.timeZone, { zone -> onChange { it.copy(timeZone = zone) } })
}

/** The web lets people store other numbers: one of those stands among the usual ones. */
private fun numbers(usual: List<Int>, stored: Int): List<Pair<Int, String>> = (usual + stored).distinct().sorted().map { it to "$it" }

@Composable
private fun Hour(title: String, note: String, hours: IntRange, selected: Int, onSelect: (Int) -> Unit) = SettingsRow(title, note = note) {
    val all = (hours + selected).distinct().sorted()
    RcSelect(all.map { RcOption(it, Words.hour(it)) }, selected, onSelect, title, Modifier.widthIn(min = 112.dp, max = 160.dp))
}

@Composable
private fun Scope(scope: ScopeState, onSpeed: (WeaknessTimeClass) -> Unit, onMonths: (Int) -> Unit, onUpdate: () -> Unit) =
    SettingsGroup("Weakness profile") {
        Column(Modifier.fillMaxWidth().padding(vertical = RcSpacing.s12), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            SettingsWords("Time controls", note = "Which of your games the profile is made from.")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                WeaknessTimeClass.entries.filter { it != WeaknessTimeClass.Unknown }.forEach { speed ->
                    RcChip(speed.title, speed in scope.speeds, { onSpeed(speed) })
                }
            }
        }
        SettingsChoice("Look back", TrainingViewModel.MONTHS.map { it to "$it months" }, scope.months, onMonths, last = true)
        Column(Modifier.fillMaxWidth().padding(vertical = RcSpacing.s12), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            if (scope.label.isNotEmpty()) RcText("Now: ${scope.label}", RcTextRole.Ui, color = RcTheme.colors.textSoft)
            val now by rememberServerNow(if (scope.retryAt > 0) 20_000 else null)
            val cooldown = TrainingViewModel.cooldown(scope.retryAt, now)
            RcButton(
                "Update Profile", onUpdate, Modifier.testTag("update-profile"), RcButtonVariant.Secondary, enabled = cooldown == null,
                loading = scope.isUpdating, loadingLabel = "Updating…",
            )
            val note = cooldown ?: "Saved. Your weakness profile is updating.".takeIf { scope.isUpdated }
            if (note != null) {
                RcText(
                    note, RcTextRole.Ui, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = if (cooldown == null) RcTheme.colors.good else RcTheme.colors.textSoft,
                )
            }
        }
    }

private val WeaknessTimeClass.title: String
    get() = when (this) {
        WeaknessTimeClass.Bullet -> "Bullet"
        WeaknessTimeClass.Blitz -> "Blitz"
        WeaknessTimeClass.Rapid -> "Rapid"
        WeaknessTimeClass.Classical -> "Classical"
        WeaknessTimeClass.Unknown -> ""
    }
