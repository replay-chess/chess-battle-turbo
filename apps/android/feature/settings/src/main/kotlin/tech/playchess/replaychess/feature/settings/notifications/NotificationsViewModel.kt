package tech.playchess.replaychess.feature.settings.notifications

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.AccountApi
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.TrainPrefsChange
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.data.service.PushSwitch
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.settings.lasting
import tech.playchess.replaychess.feature.settings.training.TimeZones
import tech.playchess.replaychess.feature.settings.ui.Words
import java.time.Instant
import java.util.TimeZone
import javax.inject.Inject

/** Push on this phone. */
internal enum class PushState { Off, On, Blocked, Failed, Missing }

@Immutable
internal data class NotificationsState(
    /** What the system allows; null: not asked it yet. */
    val allowance: PushAllowance? = null,
    val didFail: Boolean = false,
    val isTurningOn: Boolean = false,
    val isTesting: Boolean = false,
    val testNote: String? = null,
    /** The zone the reminders use; null for who has no training plan. */
    val zone: String? = null,
    val isMovingZone: Boolean = false,
)

/** Push on this phone, a test message, and the question about the time zone of the reminders. */
@HiltViewModel
internal class NotificationsViewModel @Inject constructor(
    private val api: ApiClient,
    private val push: PushSwitch,
    private val prefs: PreferencesStore,
    private val session: SessionStore,
    private val clock: ServerClock,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    private val mutable = MutableStateFlow(NotificationsState())
    val state: StateFlow<NotificationsState> = mutable.asStateFlow()

    val hasPush: Boolean get() = push.isAvailable

    /** The page came into view, perhaps from the settings of the system. */
    fun appeared() {
        viewModelScope.launch {
            val allowance = push.allowance()
            mutable.update { it.copy(allowance = allowance) }
        }
        if (mutable.value.zone != null) return
        val now = session.state.value
        if (now.entitlement?.entitled != true || now.me?.flag("train") != true) return
        viewModelScope.launch {
            api.cached(TrainApi.prefs())?.data?.let { plan -> mutable.update { it.copy(zone = plan.timeZone) } }
            try {
                val zone = api.send(TrainApi.prefs()).data.timeZone
                mutable.update { it.copy(zone = zone) }
            } catch (_: ApiException) {
                // The page works without it.
            }
        }
    }

    /** The system allows notifications already: only the server has to know this phone. */
    fun turnOn() {
        if (mutable.value.isTurningOn) return
        mutable.update { it.copy(isTurningOn = true, didFail = false) }
        app.lasting().launch {
            val answer = push.turnOn()
            mutable.update { it.copy(isTurningOn = false, didFail = answer == null) }
        }
    }

    fun turnOff() {
        mutable.update { it.copy(testNote = null, didFail = false) }
        prefs.updateDevice { it.copy(pushOff = true) }
    }

    /** To every Android phone of the person: the list does not say which entry is this one. */
    fun test() {
        if (mutable.value.isTesting) return
        mutable.update { it.copy(isTesting = true, testNote = null) }
        viewModelScope.launch {
            val note = try {
                val phones = api.send(AccountApi.pushDevices()).data.items.filter { it.platform == "android_app" && !it.disabled }
                for (phone in phones.take(MOST_PHONES)) {
                    val _ = api.send(AccountApi.testPush(phone.id))
                }
                if (phones.isEmpty()) NOT_REGISTERED else "Test sent. It should arrive in a few seconds."
            } catch (e: ApiException) {
                whyNoTest(e.error)
            }
            mutable.update { it.copy(isTesting = false, testNote = note) }
        }
    }

    private fun whyNoTest(error: ApiError): String = when {
        error.code == ApiErrorCode.RATE_LIMITED -> {
            val minutes = ((error.retryAfterSeconds ?: 3_600) + 59) / 60
            "That was the last test for now. Try again in ${Words.count(minutes.coerceAtLeast(1), "minute")}."
        }
        error.code == ApiErrorCode.CONFLICT -> NOT_REGISTERED
        error.isConnectionProblem -> "You are offline. Try again when you have a connection."
        else -> "Couldn’t send the test. Try again."
    }

    /** Hides the question about the time zone for a month. */
    fun keepZone() = prefs.updateDevice { it.copy(timeZonePromptSnoozedUntil = clock.nowMillis() + MONTH_MILLIS) }

    fun useZone(zone: String) {
        mutable.update { it.copy(isMovingZone = true) }
        app.lasting().launch {
            val answer = try {
                api.send(TrainApi.savePrefs(TrainPrefsChange(timeZone = zone))).data.timeZone
            } catch (_: ApiException) {
                null
            }
            mutable.update { it.copy(isMovingZone = false, zone = answer ?: it.zone) }
        }
    }

    companion object {
        private const val NOT_REGISTERED = "This phone isn’t registered any more. Turn push off and on again."
        private const val MOST_PHONES = 3
        private const val MONTH_MILLIS = 30L * 86_400_000

        fun pushOf(state: NotificationsState, device: DevicePreferences, hasPush: Boolean): PushState = when {
            !hasPush -> PushState.Missing
            state.allowance == PushAllowance.Blocked -> PushState.Blocked
            state.didFail -> PushState.Failed
            state.allowance == PushAllowance.Allowed && !device.pushOff -> PushState.On
            else -> PushState.Off
        }

        /** The phone's zone when it is another clock than [stored] and the person did not say to keep it. */
        fun askedZone(stored: String?, device: DevicePreferences, now: Long, phone: String = TimeZone.getDefault().id): String? = when {
            stored == null || stored == "UTC" || (device.timeZonePromptSnoozedUntil ?: 0) > now -> null
            TimeZones.isSameClock(phone, stored, Instant.ofEpochMilli(now)) -> null
            else -> phone
        }

        /** The four times of the web, and the stored one when it is another. */
        fun times(stored: String): List<String> = (listOf("08:00", "13:00", "19:00", "21:30") + stored).distinct().sorted()
    }
}
