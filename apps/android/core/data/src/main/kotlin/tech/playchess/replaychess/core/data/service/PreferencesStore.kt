package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.StateFlow
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Preferences

/**
 * Preferences that follow the account, and settings of this phone (`11` section 2). Reads are immediate and never wait for
 * the network. A change shows at once, is saved on the phone, and goes to the server 500 ms after the last one.
 */
interface PreferencesStore {
    val preferences: StateFlow<Preferences>
    val sync: StateFlow<PreferencesSync>
    val device: StateFlow<DevicePreferences>

    /** `store.update { it.copy(board = it.board.copy(autoQueen = true)) }` */
    fun update(change: (Preferences) -> Preferences)

    fun updateDevice(change: (DevicePreferences) -> DevicePreferences)

    /** Gets the server's copy. Changes that are not sent yet stay on top. */
    suspend fun refresh()

    /** Sends waiting changes now: the app goes to the background, or Retry was pressed. */
    suspend fun flush()
}

enum class PreferencesSync {
    /** Nothing was changed since the start. */
    Idle,
    Saving,

    /** Shown as "Saved" for 2.6 s. */
    Saved,

    /** The last retry failed: "Saved on this device", with Retry. */
    LocalOnly,
}
