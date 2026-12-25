package tech.playchess.replaychess.feature.train

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.RecomputeRequest
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessRow
import tech.playchess.replaychess.core.data.model.WeaknessStatus
import tech.playchess.replaychess.core.data.model.WeaknessTimeClass
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ScreenLoad
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import javax.inject.Inject

/** What is beside the profile itself. */
internal data class WeaknessUi(
    /** It became ready while the person watched: the result waits for a tap. */
    val justReady: Boolean = false,
    val isAsking: Boolean = false,
    val failures: Int = 0,
    /** The server asked to wait before the next try. */
    val pause: Pause? = null,
)

internal data class WeaknessNews(val text: String, val isError: Boolean)

/** What costs the member points, and the drills for it (07 section 11). */
@HiltViewModel
internal class WeaknessViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val analytics: Analytics,
    private val clock: ServerClock,
    private val realtime: Realtime,
    val starter: SessionStarter,
    events: UserEvents,
) : ViewModel() {
    val profile = ScreenLoad(api, viewModelScope) { TrainApi.weakness() }
    private val mutable = MutableStateFlow(WeaknessUi())
    val ui: StateFlow<WeaknessUi> = mutable.asStateFlow()
    private val untold = Channel<WeaknessNews>(Channel.BUFFERED)
    val news: Flow<WeaknessNews> = untold.receiveAsFlow()

    private var before: Weakness? = null
    private var askedForOrphan = false

    /** Only somebody who watched it being built is told; the copy on the phone may be from last week. */
    private var hasWatched = false
    private var seen = 0
    private val counted = HashSet<WeaknessStatus>()

    init {
        viewModelScope.launch {
            profile.state.mapNotNull { state ->
                // The copy on the phone, until the server has answered; a 304 makes it current.
                val isKept = state.response?.savedAt != null && (state.isLoading || state.error != null)
                state.value?.let { it to isKept }
            }.distinctUntilChanged().collect { (new, isKept) ->
                changed(before, new, isKept)
                before = new
            }
        }
        viewModelScope.launch { events.events.collect(::received) }
        viewModelScope.launch { events.resync.collect { profile.changed() } }
    }

    private fun changed(old: Weakness?, new: Weakness, isKept: Boolean) {
        if (!isKept && counted.add(new.status)) analytics.track("weakness_viewed", new.analytics)
        if (new.status == WeaknessStatus.Computing && !isKept) hasWatched = true
        if (new.status == WeaknessStatus.Ready && hasWatched) {
            hasWatched = false
            mutable.update { it.copy(justReady = true) }
        }
        val top = new.top.firstOrNull()
        val wasTop = old?.takeIf { it.status == WeaknessStatus.Ready }?.top?.firstOrNull()
        if (new.status == WeaknessStatus.Ready && top != null && wasTop != null && wasTop.pattern != top.pattern) {
            untold.trySend(WeaknessNews("Your weakness profile changed: ${top.label} is now your top pattern.", isError = false))
        }
        if (new.status == WeaknessStatus.Computing && new.progress?.orphaned == true && !askedForOrphan) {
            askedForOrphan = true
            viewModelScope.launch { quietly { api.send(TrainApi.recomputeWeakness()) } }
        }
        if (!isKept) markSeen(new)
    }

    fun showResult() {
        mutable.update { it.copy(justReady = false) }
        profile.state.value.value?.let(::markSeen)
    }

    /** Turns the dot on Train off, once for each version. */
    private fun markSeen(value: Weakness) {
        if (value.status == WeaknessStatus.Computing || ui.value.justReady) return
        if (value.version <= maxOf(value.seenVersion, seen)) return
        seen = value.version
        session.editBadges { it.copy(weaknessReady = false, trainDot = it.trainDot && it.bankDue > 0) }
        viewModelScope.launch { quietly { api.send(TrainApi.weaknessSeen(value.version)) } }
    }

    private suspend fun quietly(send: suspend () -> Unit) = try {
        send()
    } catch (_: ApiException) {
        // The next visit does it.
    }

    // Building again

    /** Shows the first stage at once and goes back when the server says no. */
    fun retry() {
        val old = profile.state.value.value ?: return
        ask(
            RecomputeRequest(),
            onFailure = {
                mutable.update { it.copy(failures = it.failures + 1) }
                profile.edit { old }
            },
        ) {
            profile.edit {
                it.copy(
                    status = WeaknessStatus.Computing,
                    failure = null,
                    progress = it.progress?.copy(pct = WeaknessText.startPct(it.games.analysed), etaSec = null, stalled = false),
                )
            }
        }
    }

    fun includeBullet() {
        analytics.track("weakness_include_bullet_clicked", mapOf("bullet_games" to profile.state.value.value?.offers?.includeBullet?.bulletGames))
        ask(RecomputeRequest(listOf(WeaknessTimeClass.Bullet, WeaknessTimeClass.Blitz, WeaknessTimeClass.Rapid)))
    }

    private fun ask(request: RecomputeRequest, onFailure: () -> Unit = {}, atOnce: () -> Unit = {}) {
        if (ui.value.isAsking) return
        mutable.update { it.copy(isAsking = true, pause = null) }
        atOnce()
        viewModelScope.launch {
            try {
                api.send(TrainApi.recomputeWeakness(request))
                profile.load(fresh = true)
            } catch (e: ApiException) {
                onFailure()
                if (e.error.code == ApiErrorCode.RATE_LIMITED) {
                    val until = clock.nowMillis() + (e.error.retryAfterSeconds ?: 60) * 1000L
                    mutable.update { it.copy(pause = Pause("Your profile was asked for recently.", until)) }
                } else {
                    untold.trySend(WeaknessNews(TrainText.failure(e.error, "Couldn’t rebuild your profile"), isError = true))
                }
            } finally {
                mutable.update { it.copy(isAsking = false) }
            }
        }
    }

    // News

    private suspend fun received(event: UserEvent) {
        when (event) {
            is UserEvent.WeaknessProgressed -> {
                val now = profile.state.value.value
                if (now?.status != WeaknessStatus.Computing || now.progress == null) return profile.changed()
                profile.edit { value ->
                    value.copy(
                        progress = value.progress?.let {
                            it.copy(
                                pct = maxOf(it.pct, event.pct),
                                etaSec = event.etaSec,
                                stalled = event.stalled,
                                analysed = event.analysed,
                                target = event.target,
                            )
                        },
                    )
                }
            }
            is UserEvent.WeaknessReady -> profile.load(fresh = true)
            else -> Unit
        }
    }

    /** Without the socket somebody has to look: after 5 s, then every 3 s, then every 10 s, for 15 minutes. */
    suspend fun poll() {
        val start = clock.deviceMillis()
        var looks = 0
        while (clock.deviceMillis() - start < POLL_MILLIS) {
            delay(if (looks == 0) 5_000L else if (looks <= 20) 3_000L else 10_000L)
            looks++
            if (profile.state.value.value?.isMoving != true) return
            if (realtime.status.value != RealtimeStatus.Live) profile.load(fresh = true)
        }
    }

    suspend fun start(row: WeaknessRow, size: Int, preview: DrillPreview): String? {
        analytics.track("weakness_drill_configured", mapOf("pattern" to row.pattern, "size" to size, "mix" to preview.mixes))
        return starter.start(
            NewSession.Weakness(pattern = row.pattern, size = size, mix = preview.mixes),
            words = "Couldn’t start the drill",
            // The membership ended: the page answers 402 too, and shows the card.
            onPaywall = { viewModelScope.launch { profile.load(fresh = true) } },
            say = { untold.trySend(WeaknessNews(it, isError = true)) },
        )?.ref
    }

    fun track(name: String, properties: Map<String, Any?> = emptyMap()) = analytics.track(name, properties)

    private companion object {
        const val POLL_MILLIS = 900_000L
    }
}

private val Weakness.analytics: Map<String, Any?>
    get() = mapOf(
        "status" to status.key,
        "patterns" to top.size + more.size,
        "games_analysed" to games.analysed,
        "games_in_scope" to games.inScope,
        "list_mode" to if (status == WeaknessStatus.Ready) listMode.key else null,
        "top_pattern" to top.firstOrNull()?.pattern,
        "band_min" to band?.min,
        "has_clock" to (breakdown?.clock != null),
        "updating" to (updating != null),
    )

/** It is being built, or takes in new games. */
internal val Weakness.isMoving: Boolean get() = status == WeaknessStatus.Computing || updating != null
