package tech.playchess.replaychess.core.data.store

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStoreFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import java.io.IOException

/**
 * Named texts in one DataStore file. Only the file of [DevicePreferences][tech.playchess.replaychess.core.data.model.DevicePreferences]
 * is in a backup.
 */
internal class TextStore(private val file: DataStore<Preferences>) {
    suspend fun read(name: String): String? = try {
        file.data.first()[stringPreferencesKey(name)]
    } catch (_: IOException) {
        null
    }

    /** Null removes it. False when the phone could not write, for example because it is full. */
    suspend fun write(name: String, text: String?): Boolean = try {
        file.edit { if (text == null) it.remove(stringPreferencesKey(name)) else it[stringPreferencesKey(name)] = text }
        true
    } catch (_: IOException) {
        false
    }

    companion object {
        /** One [TextStore] per file and process. */
        fun open(context: Context, name: String, scope: CoroutineScope) = TextStore(
            PreferenceDataStoreFactory.create(
                corruptionHandler = ReplaceFileCorruptionHandler { emptyPreferences() },
                scope = scope,
            ) { context.preferencesDataStoreFile(name) },
        )
    }
}

/** Small facts of this installation. */
internal class InstallationFile(val texts: TextStore) {
    companion object {
        const val FILE = "installation"

        const val ACCOUNT = "account"
        const val ENDED_SESSION = "ended_session"
        const val DEVICE_ID = "device_id"
        const val PUSH_TOKEN = "push_token"
        const val PUSH_REGISTERED = "push_registered"
        const val PUSH_ASKED = "push_asked"
        const val ANONYMOUS_ID = "anonymous_id"
        const val UNSENT_CONSENT = "unsent_consent"
    }
}

/** What an account keeps on the phone: one text per account. */
internal class AccountFile(val texts: TextStore) {
    companion object {
        const val FILE = "account_preferences"
    }
}

internal class DeviceFile(val texts: TextStore)
