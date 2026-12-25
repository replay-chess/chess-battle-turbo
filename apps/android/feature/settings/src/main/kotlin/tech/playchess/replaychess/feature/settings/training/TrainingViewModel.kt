package tech.playchess.replaychess.feature.settings.training

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.RecomputeRequest
import tech.playchess.replaychess.core.data.model.TrainPrefs
import tech.playchess.replaychess.core.data.model.TrainPrefsChange
import tech.playchess.replaychess.core.data.model.WeaknessTimeClass
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.ui.Words
import javax.inject.Inject

@Immutable
internal data class TrainingState(
    /** As the page shows it: a change is here before the server has it. Null: not loaded. */
    val plan: TrainPrefs? = null,
    val error: ApiError? = null,
    val isLoading: Boolean = false,
    val showsSaved: Boolean = false,
    /** Under "New positions per day". */
    val capProblem: String? = null,
    val scope: ScopeState? = null,
)

/** Which games the weakness profile is made of. */
@Immutable
internal data class ScopeState(
    val speeds: Set<WeaknessTimeClass>,
    val months: Int,
    /** "Blitz and rapid, last 6 months" */
    val label: String,
    val isUpdating: Boolean = false,
    val isUpdated: Boolean = false,
    /** The server takes no other change before this time. */
    val retryAt: Long = 0,
)

/**
 * The daily plan and the scope of the weakness profile. A change shows at once, waits 400 ms for the next one, and goes back
 * with a word when the server refuses it.
 */
@HiltViewModel
internal class TrainingViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    private val mutable = MutableStateFlow(TrainingState())
    val state: StateFlow<TrainingState> = mutable.asStateFlow()
    private val said = Channel<String>(Channel.BUFFERED)

    /** What did not work. */
    val problems: Flow<String> = said.receiveAsFlow()

    /** What the server has. */
    private var saved: TrainPrefs? = null
    private var saving: Job? = null
    private var fading: Job? = null

    private fun say(problem: String) {
        val _ = said.trySend(problem)
    }

    fun load() {
        if (mutable.value.isLoading) return
        mutable.update { it.copy(isLoading = true) }
        viewModelScope.launch {
            if (saved == null) api.cached(TrainApi.prefs())?.data?.let(::take)
            try {
                val fresh = api.send(TrainApi.prefs()).data
                // A change that is on its way stays.
                if (saving?.isActive != true) take(fresh)
                mutable.update { it.copy(error = null, isLoading = false) }
            } catch (e: ApiException) {
                mutable.update { it.copy(error = e.error, isLoading = false) }
            }
            loadScope()
        }
    }

    private fun take(plan: TrainPrefs) {
        saved = plan
        mutable.update { it.copy(plan = plan) }
    }

    private suspend fun loadScope() {
        if (mutable.value.scope != null || session.state.value.me?.flag("weakness") != true) return
        val profile = try {
            api.send(TrainApi.weakness()).data
        } catch (_: ApiException) {
            // The rest of the page works without it.
            return
        }
        val speeds = profile.scope.timeClasses.filter { it != WeaknessTimeClass.Unknown }.toSet()
        val scope = ScopeState(
            speeds.ifEmpty { setOf(WeaknessTimeClass.Blitz, WeaknessTimeClass.Rapid) },
            profile.scope.months.takeIf(MONTHS::contains) ?: DEFAULT_MONTHS, profile.scopeLabel,
        )
        mutable.update { it.copy(scope = scope) }
    }

    fun change(edit: (TrainPrefs) -> TrainPrefs) {
        val before = mutable.value.plan ?: return
        var plan = edit(before)
        // Never more new positions than positions.
        if (plan.newPerDay > plan.bankDailyCap) plan = plan.copy(newPerDay = NEW_COUNTS.last { it <= plan.bankDailyCap })
        mutable.update { it.copy(plan = plan, capProblem = null) }
        saving?.cancel()
        // A change right before the page is left counts too.
        saving = app.lasting().launch {
            delay(WAIT_MILLIS)
            save()
        }
    }

    private suspend fun save() {
        val before = saved ?: return
        val sent = mutable.value.plan ?: return
        if (before == sent) return
        try {
            val answer = api.send(TrainApi.savePrefs(patch(before, sent))).data
            saved = answer
            mutable.update { it.copy(plan = if (it.plan == sent) answer else it.plan) }
            flashSaved()
        } catch (e: ApiException) {
            mutable.update { it.copy(plan = if (it.plan == sent) before else it.plan) }
            if (e.error.code == ApiErrorCode.VALIDATION_FAILED) {
                mutable.update { it.copy(capProblem = "Use no more than ${before.bankDailyCap}.") }
            } else {
                say("Couldn’t save your training settings. Try again.")
            }
        }
    }

    private fun flashSaved() {
        mutable.update { it.copy(showsSaved = true) }
        fading?.cancel()
        fading = viewModelScope.launch {
            delay(SAVED_MILLIS)
            mutable.update { it.copy(showsSaved = false) }
        }
    }

    private fun editScope(edit: (ScopeState) -> ScopeState) = mutable.update { it.copy(scope = it.scope?.let(edit)) }

    /** One speed at least stays. */
    fun toggle(speed: WeaknessTimeClass) = editScope {
        val speeds = if (speed !in it.speeds) it.speeds + speed else (it.speeds - speed).ifEmpty { it.speeds }
        it.copy(speeds = speeds, isUpdated = false)
    }

    fun setMonths(months: Int) = editScope { it.copy(months = months, isUpdated = false) }

    fun recompute() {
        val scope = mutable.value.scope ?: return
        if (scope.isUpdating) return
        editScope { it.copy(isUpdating = true, isUpdated = false) }
        viewModelScope.launch {
            try {
                val speeds = WeaknessTimeClass.entries.filter(scope.speeds::contains)
                val _ = api.send(TrainApi.recomputeWeakness(RecomputeRequest(speeds, scope.months)))
                editScope { it.copy(isUpdating = false, isUpdated = true) }
            } catch (e: ApiException) {
                val retryAt = if (e.error.code == ApiErrorCode.RATE_LIMITED) {
                    clock.nowMillis() + (e.error.retryAfterSeconds ?: DEFAULT_RETRY_SECONDS) * 1_000L
                } else {
                    say("Couldn’t update your weakness profile. Try again.")
                    0
                }
                editScope { it.copy(isUpdating = false, retryAt = retryAt) }
            }
        }
    }

    companion object {
        val CAPS = listOf(5, 10, 15, 20, 25, 30)
        val NEW_COUNTS = listOf(0, 3, 5, 10)
        val RELEASE_HOURS = 6..12
        val DAY_STARTS = 0..6
        val MONTHS = listOf(3, 6, 12)
        private const val DEFAULT_MONTHS = 6
        private const val DEFAULT_RETRY_SECONDS = 600
        private const val WAIT_MILLIS = 400L
        private const val SAVED_MILLIS = 2_600L

        /** Only what changed. */
        fun patch(old: TrainPrefs, new: TrainPrefs) = TrainPrefsChange(
            timeZone = new.timeZone.takeIf { it != old.timeZone },
            dayStartHour = new.dayStartHour.takeIf { it != old.dayStartHour },
            releaseHour = new.releaseHour.takeIf { it != old.releaseHour },
            bankDailyCap = new.bankDailyCap.takeIf { it != old.bankDailyCap },
            newPerDay = new.newPerDay.takeIf { it != old.newPerDay },
            autoGrade = new.autoGrade.takeIf { it != old.autoGrade },
        )

        /** "You can change this again in 9 minutes." Null: now. */
        fun cooldown(retryAt: Long, now: Long): String? {
            if (retryAt <= now) return null
            val minutes = ((retryAt - now + 59_999) / 60_000).toInt()
            return "You can change this again in ${Words.count(minutes, "minute")}."
        }
    }
}
