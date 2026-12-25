package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.PreferencesData
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.RcJsonWithNulls
import tech.playchess.replaychess.core.data.model.changedLeaves
import tech.playchess.replaychess.core.data.model.withLeaves
import tech.playchess.replaychess.core.data.model.withoutLeaves
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.store.TextStore
import javax.inject.Inject
import javax.inject.Singleton

/**
 * [PreferencesStore] over DataStore and `PATCH /api/me/preferences` (`11` section 2.1). What the person changed and the server
 * does not have yet is kept as a patch of single values, so two devices never undo each other's changes.
 *
 * Without an account the changes stay on the phone, and the account's own preferences replace them after the sign-in.
 */
@Singleton
internal class AccountPreferences @Inject constructor(
    private val api: ApiClient,
    private val auth: AuthProvider,
    accountFile: AccountFile,
    deviceFile: DeviceFile,
    @AppScope private val scope: CoroutineScope,
) : PreferencesStore {
    /** What the phone knows of one account. [unsent] has the form of a patch. */
    @Serializable
    private data class Copy(val server: Preferences = Preferences(), val version: Int = 0, val unsent: JsonObject = JsonObject(emptyMap())) {
        val shown: Preferences
            get() = if (unsent.isEmpty()) server else RcJson.decodeFromJsonElement(Preferences.serializer(), server.toJson().withLeaves(unsent))
    }

    private val lock = Any()
    private var owner: String? = null
    private var copy = Copy()

    private val shown = MutableStateFlow(Preferences())
    private val progress = MutableStateFlow(PreferencesSync.Idle)
    private val onDevice = MutableStateFlow(DevicePreferences())
    private val loadedOwner = MutableStateFlow<String?>(null)
    private val deviceLoaded = MutableStateFlow(false)

    override val preferences: StateFlow<Preferences> = shown.asStateFlow()
    override val sync: StateFlow<PreferencesSync> = progress.asStateFlow()
    override val device: StateFlow<DevicePreferences> = onDevice.asStateFlow()

    private val writer = Writer(accountFile.texts)
    private val deviceWriter = Writer(deviceFile.texts)
    private val changes = Channel<Unit>(Channel.CONFLATED)
    private val sending = Mutex()
    private var savedNote: Job? = null

    init {
        scope.launch {
            deviceFile.texts.read(DEVICE)?.let { text ->
                runCatching { RcJson.decodeFromString(DevicePreferences.serializer(), text) }.getOrNull()?.let { onDevice.value = it }
            }
            deviceLoaded.value = true
        }
        scope.launch {
            auth.user.collectLatest { user ->
                if (user != AuthUser.Loading()) open(accountFile.texts, user.accountId ?: NOBODY)
            }
        }
        scope.launch {
            for (change in changes) {
                // Every further change starts the wait again.
                do {
                    val another = withTimeoutOrNull(QUIET_MILLIS) { changes.receive() }
                } while (another != null)
                sendWithRetries()
            }
        }
    }

    private suspend fun open(file: TextStore, account: String) {
        if (synchronized(lock) { owner } == account) return
        val saved = file.read(account)?.let { runCatching { RcJson.decodeFromString(Copy.serializer(), it) }.getOrNull() } ?: Copy()
        synchronized(lock) {
            // Changes from before the file was read belong to whoever is here.
            val early = if (owner == null) copy.unsent else JsonObject(emptyMap())
            owner = account
            copy = saved.copy(unsent = saved.unsent.withLeaves(early))
            shown.value = copy.shown
            progress.value = PreferencesSync.Idle
        }
        loadedOwner.value = account
        if (copyNow().unsent.isNotEmpty()) changes.trySend(Unit)
    }

    /** Returns when [preferences] and [device] show what the phone has saved for this account. */
    suspend fun awaitLoaded(account: String?) {
        deviceLoaded.first { it }
        loadedOwner.first { it == (account ?: NOBODY) }
    }

    override fun update(change: (Preferences) -> Preferences) {
        // Saved while the lock is held: after a sign-out nothing of the last person may be written any more.
        val account = synchronized(lock) {
            val before = shown.value
            val after = change(before)
            val patch = changedLeaves(before.toJson(), after.toJson()).onlyWhatTheServerTakes(after)
            shown.value = after
            if (patch.isEmpty()) return
            copy = copy.copy(unsent = copy.unsent.withLeaves(patch))
            owner?.also { writer.save(it, RcJson.encodeToString(Copy.serializer(), copy)) }
        }
        if (account == NOBODY) return
        savedNote?.cancel()
        progress.value = PreferencesSync.Saving
        changes.trySend(Unit)
    }

    override fun updateDevice(change: (DevicePreferences) -> DevicePreferences) {
        val now = synchronized(lock) { change(onDevice.value).also { onDevice.value = it } }
        deviceWriter.save(DEVICE, RcJson.encodeToString(DevicePreferences.serializer(), now))
    }

    override suspend fun refresh() {
        val account = signedIn() ?: return
        val answer = try {
            api.send(MeApi.preferences().copy(account = account)).data
        } catch (_: ApiException) {
            return
        }
        accept(account, answer, sent = null)
    }

    /** `prefs:updated` of the socket. */
    suspend fun refreshIfOlderThan(version: Int) {
        if (copyNow().version < version) refresh()
    }

    override suspend fun flush() {
        if (copyNow().unsent.isNotEmpty() && !sendOnce()) sent(PreferencesSync.LocalOnly)
    }

    /** The network is back, or the app was opened: send what is left from before. */
    fun sendLeftovers() {
        if (signedIn() != null && copyNow().unsent.isNotEmpty()) changes.trySend(Unit)
    }

    /** Sign-out. The settings of the phone stay. */
    suspend fun forget(account: String) {
        synchronized(lock) {
            if (owner == account) {
                copy = Copy()
                shown.value = Preferences()
                progress.value = PreferencesSync.Idle
            }
            writer.save(account, null)
        }
        writer.write()
    }

    private suspend fun sendWithRetries() {
        if (copyNow().unsent.isEmpty()) return
        if (signedIn() == null) return sent(PreferencesSync.LocalOnly)
        progress.value = PreferencesSync.Saving
        if (sendOnce()) return
        for (wait in RETRY_MILLIS) {
            delay(wait)
            if (sendOnce()) return
        }
        sent(PreferencesSync.LocalOnly)
    }

    /** True when nothing is left to send. */
    private suspend fun sendOnce(): Boolean = sending.withLock {
        val account = signedIn() ?: return false
        val (patch, version) = copyNow().let { it.unsent to it.version }
        if (patch.isEmpty()) return true
        val result = try {
            accept(account, api.send(MeApi.savePreferences(patch, version).copy(account = account)).data, patch)
            PreferencesSync.Saved
        } catch (e: ApiException) {
            // The server will never take this one. Sending it again would block every later change, so the old value returns.
            if (e.error.status != 400 && e.error.status != 413 && e.error.status != 422) return false
            accept(account, PreferencesData(copyNow().server, copyNow().version), patch)
            PreferencesSync.Idle
        }
        if (copyNow().unsent.isEmpty()) sent(result) else changes.trySend(Unit)
        true
    }

    private fun accept(account: String, answer: PreferencesData, sent: JsonObject?) {
        synchronized(lock) {
            if (owner != account || answer.version < copy.version) return
            copy = Copy(answer.prefs, answer.version, if (sent == null) copy.unsent else copy.unsent.withoutLeaves(sent))
            shown.value = copy.shown
            writer.save(account, RcJson.encodeToString(Copy.serializer(), copy))
        }
    }

    private fun sent(result: PreferencesSync) {
        progress.value = result
        savedNote?.cancel()
        if (result != PreferencesSync.Saved) return
        savedNote = scope.launch {
            delay(SAVED_NOTE_MILLIS)
            progress.compareAndSet(PreferencesSync.Saved, PreferencesSync.Idle)
        }
    }

    private fun copyNow(): Copy = synchronized(lock) { copy }

    /** The account whose preferences are open, when it can also be asked for. */
    private fun signedIn(): String? = (auth.user.value as? AuthUser.Known)?.id?.takeIf { it == synchronized(lock) { owner } }

    /** The server refuses its own fields, and wants both parts of the answer about AI together. */
    private fun JsonObject.onlyWhatTheServerTakes(now: Preferences): JsonObject = JsonObject(
        buildMap {
            this@onlyWhatTheServerTakes.forEach { (section, value) ->
                val part = when (section) {
                    "ai" -> JsonObject(now.toJson().getValue("ai").jsonObject - "at")
                    "notifications" -> value.jsonObject.without("quietHours", "start", "end")
                    else -> value.jsonObject
                }
                if (part.isNotEmpty()) put(section, part)
            }
        },
    )

    private fun JsonObject.without(group: String, vararg names: String): JsonObject {
        val own = this[group]?.jsonObject ?: return this
        val rest = JsonObject(own - names.toSet())
        return JsonObject(if (rest.isEmpty()) this - group else this + (group to rest))
    }

    /** Writes one after the other, and only the newest of several waiting ones. */
    private inner class Writer(private val file: TextStore) {
        private val waiting = LinkedHashMap<String, String?>()
        private val one = Mutex()

        /** [text] null: delete it. */
        fun save(name: String, text: String?) {
            synchronized(waiting) { waiting[name] = text }
            scope.launch { write() }
        }

        /** Returns when everything saved so far is in the file. */
        suspend fun write() = one.withLock {
            val now = synchronized(waiting) { LinkedHashMap(waiting).also { waiting.clear() } }
            now.forEach { (name, text) -> file.write(name, text) }
        }
    }

    private companion object {
        /** Not a Clerk id, so no account can have it. */
        const val NOBODY = "nobody"
        const val DEVICE = "device"
        const val QUIET_MILLIS = 500L
        const val SAVED_NOTE_MILLIS = 2_600L
        val RETRY_MILLIS = listOf(1_000L, 3_000L, 9_000L)

        fun Preferences.toJson(): JsonObject = RcJsonWithNulls.encodeToJsonElement(Preferences.serializer(), this).jsonObject
    }
}
