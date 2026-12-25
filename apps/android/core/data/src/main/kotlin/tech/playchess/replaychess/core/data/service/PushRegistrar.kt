package tech.playchess.replaychess.core.data.service

import android.content.Context
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.api.AccountApi
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.PushDevice
import tech.playchess.replaychess.core.data.store.InstallationFile
import java.util.Optional
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/** Whether the system lets this app show notifications, and under which name Firebase knows it. */
internal class PushPermission(val appId: String, val isGranted: () -> Boolean) {
    @Inject constructor(@ApplicationContext context: Context) :
        this(context.packageName, { NotificationManagerCompat.from(context).areNotificationsEnabled() })
}

/**
 * Tells the server where this phone gets its notifications (`10` section 9.5): with a session, the permission of the system
 * and the switch of this phone. One registration per account, token and version of the app; it is not repeated.
 */
@Singleton
internal class PushRegistrar @Inject constructor(
    private val api: ApiClient,
    private val auth: AuthProvider,
    private val installation: InstallationFile,
    private val preferences: PreferencesStore,
    private val permission: PushPermission,
    private val config: AppConfig,
    @AppScope private val scope: CoroutineScope,
    private val source: Optional<PushTokenSource> = Optional.empty(),
) : PushTokenSink, PushClickReporter, PushGate, PushSwitch {
    private val one = Mutex()

    /** What the server refused in this run of the app. Asking again would only use up the ten calls an hour. */
    private var refused: String? = null

    /** From the last registration that worked in this run. */
    private var nextReminderAt: String? = null

    /** A sign-out is going on: nothing may put the phone back on the list. */
    private var isLeaving = false

    override fun onToken(token: String) {
        scope.launch {
            installation.texts.write(InstallationFile.PUSH_TOKEN, token)
            update()
        }
    }

    override fun onClicked(id: String, signature: String) {
        scope.launch {
            try {
                api.send(AccountApi.pushClicked(id, signature))
            } catch (_: ApiException) {
                // Only a statistic: not worth a second try.
            }
        }
    }

    override suspend fun mayShow(): Boolean {
        // Firebase may have started the app only for this message.
        val account = withTimeoutOrNull(START_MILLIS) { auth.user.first { it != AuthUser.Loading() } }?.accountId ?: return false
        return installation.texts.read(InstallationFile.PUSH_REGISTERED)?.startsWith("$account ") == true
    }

    override val isAvailable: Boolean get() = source.map { it.isAvailable }.orElse(false)

    override suspend fun allowance(): PushAllowance = when {
        permission.isGranted() -> PushAllowance.Allowed
        // Before Android 13 there is no question: whoever has it off has switched it off.
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || installation.texts.read(InstallationFile.PUSH_ASKED) != null ->
            PushAllowance.Blocked
        else -> PushAllowance.Unasked
    }

    override suspend fun systemHasAsked() {
        installation.texts.write(InstallationFile.PUSH_ASKED, "1")
    }

    override suspend fun turnOn(): PushOn? {
        preferences.updateDevice { it.copy(pushOff = false) }
        source.orElse(null)?.token()?.let { installation.texts.write(InstallationFile.PUSH_TOKEN, it) }
        one.withLock {
            refused = null
            // Registered or not, the answer has the time of the next reminder.
            installation.texts.write(InstallationFile.PUSH_REGISTERED, null)
        }
        update()
        return one.withLock { PushOn(nextReminderAt).takeIf { installation.texts.read(InstallationFile.PUSH_REGISTERED) != null } }
    }

    /** Registers this phone, or takes it off the list, whatever fits now. Call it after a sign-in and when a setting changed. */
    suspend fun update(): Unit = one.withLock {
        val account = (auth.user.value as? AuthUser.Known)?.id?.takeIf { !isLeaving } ?: return
        val token = installation.texts.read(InstallationFile.PUSH_TOKEN)
        if (token == null || !permission.isGranted() || preferences.device.value.pushOff) return remove(account)
        val wanted = "$account ${config.versionCode} $token"
        if (wanted == refused || wanted == installation.texts.read(InstallationFile.PUSH_REGISTERED)) return
        val device = PushDevice(token = token, appId = permission.appId, deviceId = deviceId(), appVersion = config.versionName.take(MOST_LETTERS))
        try {
            nextReminderAt = api.send(AccountApi.registerPush(device).copy(account = account)).data.nextReminderAt
            installation.texts.write(InstallationFile.PUSH_REGISTERED, wanted)
        } catch (e: ApiException) {
            if (!e.error.isConnectionProblem) refused = wanted
        }
    }

    /** Before the sign-out, while the session still works. */
    suspend fun unregister(): Unit = one.withLock {
        isLeaving = true
        val account = (auth.user.value as? AuthUser.Known)?.id ?: return
        remove(account)
    }

    /** The session has ended: the next person may be registered. */
    suspend fun onSignedOut() = one.withLock { isLeaving = false }

    private suspend fun remove(account: String) {
        if (installation.texts.read(InstallationFile.PUSH_REGISTERED)?.startsWith("$account ") != true) return
        try {
            api.send(AccountApi.removePush(deviceId()).copy(account = account))
        } catch (e: ApiException) {
            if (e.error.isConnectionProblem) return
        }
        installation.texts.write(InstallationFile.PUSH_REGISTERED, null)
    }

    /** One id per installation; the server asks for a UUID in small letters. */
    private suspend fun deviceId(): String = installation.texts.read(InstallationFile.DEVICE_ID)
        ?: UUID.randomUUID().toString().also { installation.texts.write(InstallationFile.DEVICE_ID, it) }

    private companion object {
        /** `PushDeviceBody.appVersion`. */
        const val MOST_LETTERS = 20
        const val START_MILLIS = 5_000L
    }
}
