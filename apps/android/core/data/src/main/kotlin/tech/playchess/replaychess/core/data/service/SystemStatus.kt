package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.SystemApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.http.ApiSignal
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.model.SystemNotice
import javax.inject.Inject
import javax.inject.Singleton

/** Whether the app can work now: maintenance, the versions that the server still answers, and the network. */
interface SystemStatus {
    /** The notice of now, or null. [SystemNotice.closesApp] shows the maintenance screen, everything else a banner. */
    val notice: StateFlow<SystemNotice?>

    /** Not null: this version is refused, and the only thing left is the update screen. */
    val updateRequired: StateFlow<UpdateRequired?>

    /** Not null: a newer version is in the store. This one still works. */
    val newVersion: StateFlow<UpdateRequired?>

    /** False while the phone has no network: show what is saved and say so. True does not promise that the server answers. */
    val online: StateFlow<Boolean>

    suspend fun refresh()
}

/** [minVersion]: what to update to. [storeUrl] null: open the app's own page in the store. */
data class UpdateRequired(val minVersion: String?, val storeUrl: String?)

@Singleton
internal class ServerStatus @Inject constructor(
    private val api: ApiClient,
    private val config: AppConfig,
    phone: PhoneState,
    signals: ApiSignals,
    @AppScope scope: CoroutineScope,
) : SystemStatus {
    override val online: StateFlow<Boolean> = phone.online
    private val currentNotice = MutableStateFlow<SystemNotice?>(null)
    private val update = MutableStateFlow<UpdateRequired?>(null)
    override val notice: StateFlow<SystemNotice?> = currentNotice.asStateFlow()
    override val updateRequired: StateFlow<UpdateRequired?> = update.asStateFlow()
    private val newer = MutableStateFlow<UpdateRequired?>(null)
    override val newVersion: StateFlow<UpdateRequired?> = newer.asStateFlow()

    private val one = Mutex()
    private var askedAt = 0L

    init {
        scope.launch {
            signals.all.collect { signal ->
                when (signal) {
                    is ApiSignal.UpdateRequired -> update.value = signal.error.toUpdate()
                    is ApiSignal.Maintenance -> launch { refreshIfOlderThan(MAINTENANCE_PAUSE_MILLIS) }
                    else -> Unit
                }
            }
        }
    }

    override suspend fun refresh() = refreshIfOlderThan(0)

    suspend fun refreshIfOlderThan(millis: Long): Unit = one.withLock {
        val now = System.nanoTime() / 1_000_000
        if (askedAt != 0L && now - askedAt < millis) return
        val info = try {
            api.send(SystemApi.info()).data
        } catch (_: ApiException) {
            return
        }
        askedAt = now
        currentNotice.value = info.notice
        val android = info.clients?.android ?: return
        fun olderThan(version: String?) =
            if (isOlder(config.versionName, version)) UpdateRequired(version, android.storeUrl) else null
        update.value = olderThan(android.min)
        newer.value = olderThan(android.latest)
    }

    private fun ApiError.toUpdate() = UpdateRequired(detail("minVersion"), detail("storeUrl"))

    internal companion object {
        const val FRESH_MILLIS = 5L * 60 * 1_000
        private const val MAINTENANCE_PAUSE_MILLIS = 10_000L

        /** Compares `1.10.0` with `1.9`. A version that is no version is never too old. */
        fun isOlder(version: String, minimum: String?): Boolean {
            val own = numbers(version) ?: return false
            val least = minimum?.let(::numbers) ?: return false
            for (i in 0 until maxOf(own.size, least.size)) {
                val difference = own.getOrElse(i) { 0 } - least.getOrElse(i) { 0 }
                if (difference != 0) return difference < 0
            }
            return false
        }

        private fun numbers(version: String): List<Int>? =
            version.substringBefore('-').substringBefore(' ').split('.').map { it.toIntOrNull() ?: return null }
    }
}
