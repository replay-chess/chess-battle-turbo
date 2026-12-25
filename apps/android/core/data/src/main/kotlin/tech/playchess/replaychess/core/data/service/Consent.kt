package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.ConsentChoice
import tech.playchess.replaychess.core.data.model.ConsentMethod
import tech.playchess.replaychess.core.data.model.ConsentRequest
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.store.InstallationFile
import java.security.SecureRandom
import java.util.Optional
import javax.inject.Inject
import javax.inject.Singleton

/** Whether this phone may collect analytics (`11` section 13). Off until the person says yes. */
interface ConsentStore {
    /** Null: not asked yet, so Home shows the card. */
    val analyticsAllowed: Flow<Boolean?>

    /** The account was asked for a choice made on another device, with or without an answer. Before that Home asks nobody. */
    val isAccountRead: StateFlow<Boolean> get() = MutableStateFlow(true)

    /** [method]: which button it was. Counts on this phone at once, and goes to the server as the proof. */
    fun choose(analytics: Boolean, method: ConsentMethod)
}

/** Where the events go once they are allowed. `:app` has the only one that knows an analytics library. */
interface AnalyticsSink {
    fun track(name: String, properties: Map<String, Any?>)

    fun screen(path: String)

    fun identify(userRef: String)

    /** Stops, and forgets the id of the person. */
    fun reset()
}

/**
 * The choice of this phone and the choice of the account. A choice made here while signed out goes to the account at the next
 * sign-in when it is the newer one; otherwise the choice of the account counts here. A sign-out changes nothing.
 */
@Singleton
internal class AccountConsent @Inject constructor(
    private val api: ApiClient,
    private val auth: AuthProvider,
    private val preferences: PreferencesStore,
    private val installation: InstallationFile,
    @AppScope private val scope: CoroutineScope,
) : ConsentStore {
    override val analyticsAllowed: Flow<Boolean?> = preferences.device
        .map { device -> device.consentAnsweredAt?.let { device.analyticsAllowed } }.distinctUntilChanged()

    private val accountRead = MutableStateFlow(false)
    override val isAccountRead: StateFlow<Boolean> = accountRead.asStateFlow()

    override fun choose(analytics: Boolean, method: ConsentMethod) {
        val now = System.currentTimeMillis()
        preferences.updateDevice { it.copy(analyticsAllowed = analytics, replayAllowed = false, consentAnsweredAt = now) }
        scope.launch {
            installation.texts.write(InstallationFile.UNSENT_CONSENT, "$now")
            send(preferences.device.value, method)
        }
    }

    /** After a sign-in and at every start with a session. */
    suspend fun joinAccount() {
        try {
            // 404: this server keeps no choices. Without an answer nothing changes; the next start asks again.
            val stored = try {
                api.send(MeApi.consent()).data.consent
            } catch (_: ApiException) {
                return
            }
            join(stored)
        } finally {
            accountRead.value = true
        }
    }

    private suspend fun join(stored: ConsentChoice?) {
        val device = preferences.device.value
        val here = device.consentAnsweredAt
        val unsent = here != null && installation.texts.read(InstallationFile.UNSENT_CONSENT) == "$here"
        val there = stored?.at.isoMillis()
        if (unsent && (there == null || there < here)) return send(device, ConsentMethod.Save)
        installation.texts.write(InstallationFile.UNSENT_CONSENT, null)
        if (stored == null || there == null || (there == here && stored.analytics == device.analyticsAllowed)) return
        preferences.updateDevice { it.copy(analyticsAllowed = stored.analytics, replayAllowed = false, consentAnsweredAt = there) }
    }

    private suspend fun send(device: DevicePreferences, method: ConsentMethod) {
        val signedIn = auth.user.value is AuthUser.Known
        val request = ConsentRequest(analytics = device.analyticsAllowed, method = method, anonId = if (signedIn) null else anonymousId())
        try {
            api.send(MeApi.saveConsent(request))
            // Signed out it is only the proof. The account still has to get it.
            if (signedIn) installation.texts.write(InstallationFile.UNSENT_CONSENT, null)
        } catch (_: ApiException) {
            // Still marked as unsent.
        }
    }

    private suspend fun anonymousId(): String = installation.texts.read(InstallationFile.ANONYMOUS_ID) ?: run {
        val random = SecureRandom()
        val id = String(CharArray(ID_LENGTH) { ID_LETTERS[random.nextInt(ID_LETTERS.length)] })
        installation.texts.write(InstallationFile.ANONYMOUS_ID, id)
        id
    }

    private companion object {
        const val ID_LENGTH = 16
        const val ID_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    }
}

/** [Analytics] that lets nothing through before the person allows it (ruling R32). */
@Singleton
internal class GatedAnalytics @Inject constructor(
    private val sink: Optional<AnalyticsSink>,
    private val preferences: PreferencesStore,
    @AppScope scope: CoroutineScope,
) : Analytics {
    @Volatile
    private var person: String? = null

    init {
        scope.launch {
            preferences.device.map { it.analyticsAllowed }.distinctUntilChanged().drop(1).collect { allowed ->
                if (allowed) person?.let { id -> sink.ifPresent { it.identify(id) } } else sink.ifPresent(AnalyticsSink::reset)
            }
        }
    }

    override fun track(name: String, properties: Map<String, Any?>) = ifAllowed { it.track(name, properties) }

    override fun screen(path: String) = ifAllowed { it.screen(path) }

    override fun identify(userRef: String) {
        person = userRef
        ifAllowed { it.identify(userRef) }
    }

    override fun reset() {
        person = null
        ifAllowed(AnalyticsSink::reset)
    }

    private fun ifAllowed(use: (AnalyticsSink) -> Unit) {
        if (preferences.device.value.analyticsAllowed) sink.ifPresent(use)
    }
}
