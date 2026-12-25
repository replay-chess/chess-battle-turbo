package tech.playchess.replaychess.feature.settings.account

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import javax.inject.Inject

/** Puts the ZIP with the person's data where they want it. The app itself keeps no copy. */
internal fun interface ExportSaver {
    /** [address] works for ten minutes and needs no session. Throws [IOException]. */
    suspend fun save(address: String, target: Uri)
}

internal class ExportDownload @Inject constructor(@param:ApplicationContext private val context: Context) : ExportSaver {
    override suspend fun save(address: String, target: Uri) = runInterruptible(Dispatchers.IO) {
        try {
            download(address, target)
        } catch (e: IOException) {
            // Half a file is worse than none.
            try {
                val _ = DocumentsContract.deleteDocument(context.contentResolver, target)
            } catch (_: Exception) {
                // Some places cannot delete.
            }
            throw e
        }
    }

    private fun download(address: String, target: Uri) {
        val connection = URL(address).openConnection() as HttpURLConnection
        connection.connectTimeout = TIMEOUT
        connection.readTimeout = TIMEOUT
        try {
            if (connection.responseCode != HttpURLConnection.HTTP_OK) throw IOException("The file answered ${connection.responseCode}")
            val output = context.contentResolver.openOutputStream(target, "wt") ?: throw IOException("Cannot write there")
            output.use { connection.inputStream.use { input -> val _ = input.copyTo(it) } }
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        const val TIMEOUT = 30_000
    }
}
