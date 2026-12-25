package tech.playchess.replaychess.feature.train

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.TrainPrefsChange
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.TrainToday
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import java.util.TimeZone
import javax.inject.Inject

/** Today's plan, kept right over midnight, the release of new cards and the events of the member (07 section 4). */
@HiltViewModel
internal class HubViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val analytics: Analytics,
    private val clock: ServerClock,
    val starter: SessionStarter,
    events: UserEvents,
) : ViewModel() {
    val today = ScreenLoad(api, viewModelScope) { TrainApi.today() }

    private val newDay = MutableStateFlow(false)

    /** The plan on the screen is yesterday's: the new one is on its way. */
    val isNewDay: StateFlow<Boolean> = newDay.asStateFlow()

    init {
        viewModelScope.launch { events.events.collect(::received) }
        viewModelScope.launch { events.resync.collect { today.changed() } }
        viewModelScope.launch { today.state.mapNotNull { it.value }.distinctUntilChangedBy { it.dayKey }.collect(::viewed) }
        viewModelScope.launch { today.state.mapNotNull { it.value }.collect(::syncTimeZone) }
    }

    suspend fun refresh() {
        today.load(fresh = true)
        try {
            val badges = api.send(MeApi.badges()).data
            session.editBadges { badges }
        } catch (_: ApiException) {
            // The counts of before stay. The hub itself says when something is wrong.
        }
    }

    private fun received(event: UserEvent) {
        when (event) {
            is UserEvent.BankDueChanged -> due(event.bankDue)
            is UserEvent.MistakesAdded -> due(event.bankDue)
            is UserEvent.AnalysisDone, is UserEvent.AnalysisBatch, is UserEvent.WeaknessReady, is UserEvent.MilestoneAwarded -> today.changed()
            else -> Unit
        }
    }

    private fun due(count: Int) {
        today.edit { it.copy(allTraining = it.allTraining.copy(bank = it.allTraining.bank.copy(due = count))) }
        today.changed()
    }

    // The clock

    private var released: String? = null

    /** As long as the screen is in view: a new training day, and the cards that are released at a fixed time (07 section 4.3). */
    suspend fun watchTheClock() {
        while (currentCoroutineContext().isActive) {
            tick()
            val release = today.state.value.value?.nextBatch?.at?.isoMillis()?.minus(clock.nowMillis())?.takeIf { it > 0 }
            delay(minOf(MINUTE_MILLIS, release?.plus(500) ?: MINUTE_MILLIS))
        }
    }

    suspend fun tick() {
        val value = today.state.value.value ?: return
        val now = clock.nowMillis()
        val release = value.nextBatch?.at
        if (TrainingDay.key(now, value.prefs) > value.dayKey) {
            newDay.value = true
            today.load(fresh = true)
            newDay.value = false
        } else if (release != null && release != released && (release.isoMillis() ?: Long.MAX_VALUE) <= now) {
            released = release
            refresh()
        }
    }

    private var zoneSent: String? = null

    /** A member without a time zone gets the one of the phone, once (07 section 1.4). */
    private fun syncTimeZone(value: TrainToday) {
        val zone = TimeZone.getDefault().id
        if (value.prefs.timeZone != "UTC" || zone in UtcNames || zoneSent == zone || today.state.value.isOffline) return
        zoneSent = zone
        viewModelScope.launch {
            try {
                api.send(TrainApi.savePrefs(TrainPrefsChange(timeZone = zone)))
                today.load(fresh = true)
            } catch (_: ApiException) {
                // Settings has the same choice.
            }
        }
    }

    // Starting

    suspend fun startPlan(say: (String) -> Unit): TrainSession? {
        val value = today.state.value.value
        return starter.start(NewSession.Daily(), onPaywall = { reload() }, say = say)?.also {
            analytics.track(
                "train_plan_started",
                mapOf("steps" to value?.plan?.total, "est_min" to value?.plannedMinutes, "resumed" to (it.resumeIndex > 0)),
            )
        }
    }

    suspend fun startOpenings(say: (String) -> Unit): TrainSession? =
        starter.start(OpeningsFromHub, onPaywall = { reload() }, say = say)

    /** A membership that ended: the hub answers 402 too, and shows the card. */
    private fun reload() {
        viewModelScope.launch { today.load(fresh = true) }
    }

    fun clicked(target: String) = analytics.track("train_hub_link_clicked", mapOf("target" to target))

    private fun viewed(value: TrainToday) = analytics.track(
        "train_hub_viewed",
        mapOf(
            "state" to value.state.key,
            "due_shown" to value.due.shown,
            "due_raw" to value.due.raw,
            "plan_done" to value.plan.done,
            "plan_total" to value.plan.total,
            "streak" to value.streak.current,
        ),
    )

    companion object {
        val OpeningsFromHub = NewSession.Openings(SessionSource.Hub)
        private const val MINUTE_MILLIS = 60_000L
        private val UtcNames = setOf("UTC", "Etc/UTC", "GMT")
    }
}
