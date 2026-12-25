package tech.playchess.replaychess.core.data.service

import dagger.Lazy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.RcJson
import java.util.Optional
import javax.inject.Inject
import javax.inject.Singleton

/** Keeps the services of this module up to date without a screen asking for it. Runs from the first screen on. */
@Singleton
internal class BackgroundWork @Inject constructor(
    private val auth: AuthProvider,
    private val phone: PhoneState,
    private val session: AccountSession,
    private val preferences: AccountPreferences,
    private val outbox: AccountOutbox,
    private val push: PushRegistrar,
    private val consent: AccountConsent,
    private val status: ServerStatus,
    private val realtime: Optional<Lazy<Realtime>>,
    @AppScope private val scope: CoroutineScope,
) {
    private var started = false

    @Synchronized
    fun start() {
        if (started) return
        started = true
        scope.launch { onForeground() }
        scope.launch { phone.online.drop(1).collect { if (it) sendLeftovers() } }
        scope.launch { onSignedIn() }
        scope.launch { preferences.device.map { it.pushOff }.distinctUntilChanged().drop(1).collect { push.update() } }
        // A membership that ended on another device: the screens show the card, and the answers wait.
        scope.launch { outbox.results.filter { it is OutboxResult.NeedsMembership }.conflate().collect { session.refresh() } }
        realtime.ifPresent { scope.launch { listen(it.get()) } }
    }

    private suspend fun onForeground() {
        var hiddenAt: Long? = null
        phone.foreground.collectLatest { visible ->
            if (!visible) {
                hiddenAt = now()
                outbox.handOver()
                preferences.flush()
                return@collectLatest
            }
            auth.retry()
            sendLeftovers()
            scope.launch { status.refreshIfOlderThan(ServerStatus.FRESH_MILLIS) }
            val away = hiddenAt?.let { now() - it } ?: return@collectLatest
            // The session loads itself at the start. Here the app comes back from the background.
            if (away > SHORT_ABSENCE_MILLIS) scope.launch { session.refresh() }
            if (away > ServerStatus.FRESH_MILLIS) scope.launch { preferences.refresh() }
            scope.launch { push.update() }
        }
    }

    private suspend fun onSignedIn() {
        session.state.map { state -> (state as? SessionState.SignedIn)?.takeIf { !it.stale }?.me?.user?.ref }.distinctUntilChanged()
            .collectLatest { user ->
                if (user == null) return@collectLatest
                preferences.refresh()
                sendLeftovers()
                consent.joinAccount()
                push.update()
            }
    }

    private fun sendLeftovers() {
        outbox.wake()
        preferences.sendLeftovers()
    }

    /** Events for this user (`03` section 12). `UserEvents` of `:core:realtime` keeps the socket open for them. */
    private suspend fun listen(realtime: Realtime) {
        scope.launch {
            realtime.events("entitlement:changed").collect { event ->
                event["entitlement"]
                    ?.let { runCatching { RcJson.decodeFromJsonElement(Entitlement.serializer(), it) }.getOrNull() }
                    ?.let(session::onEntitlement)
                session.refresh()
                outbox.wake()
            }
        }
        scope.launch {
            realtime.events("prefs:updated").collect { event ->
                event["version"]?.jsonPrimitive?.intOrNull?.let { preferences.refreshIfOlderThan(it) }
            }
        }
        scope.launch { realtime.events("system:notice").collect { status.refresh() } }
        // The numbers and the dot of the shell. The training screens load the rest themselves.
        for (name in listOf("bank:due_changed", "mistakes:added")) scope.launch {
            realtime.events(name).collect { event ->
                event["bankDue"]?.jsonPrimitive?.intOrNull?.let { due -> session.onBadges { it.copy(bankDue = due) } }
            }
        }
        scope.launch { realtime.events("weakness:ready").collect { session.onBadges { it.copy(weaknessReady = true) } } }
        realtime.status.drop(1).collect { if (it == RealtimeStatus.Live) status.refreshIfOlderThan(ServerStatus.FRESH_MILLIS) }
    }

    private fun now() = System.nanoTime() / 1_000_000

    private companion object {
        const val SHORT_ABSENCE_MILLIS = 10_000L
    }
}
