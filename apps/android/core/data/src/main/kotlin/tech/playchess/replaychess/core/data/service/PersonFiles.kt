package tech.playchess.replaychess.core.data.service

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.Storage
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Small texts of a screen that belong to one person and stay on this phone: a question that was not sent yet, a practice game.
 * Nobody else on this phone sees them, and they are gone after a sign-out.
 */
interface PersonFiles {
    /** Null when there is none, or nobody is signed in. [name]: letters, digits and `-`, `coach-draft-cm4w…`. */
    suspend fun read(name: String): String?

    /** Null removes it. Does nothing when nobody is signed in or the phone is full. */
    suspend fun write(name: String, text: String?)
}

/** One small file per text, in a folder per account. */
@Singleton
internal class PersonFolder @Inject constructor(@Storage private val context: Context, private val auth: AuthProvider) : PersonFiles, SignOutStep {
    private val one = Mutex()

    /** Who signed out, until somebody signs in again: a screen that still lives must not bring its text back. */
    private var gone: AuthUser? = null

    override suspend fun read(name: String): String? = files { folder ->
        try {
            AtomicFile(file(folder, name)).readFully().decodeToString()
        } catch (_: IOException) {
            null
        }
    }

    override suspend fun write(name: String, text: String?) {
        files { folder -> if (text == null) AtomicFile(file(folder, name)).delete() else save(folder, name, text) }
    }

    override suspend fun onSignOut() {
        one.withLock {
            gone = auth.user.value
            withContext(Dispatchers.IO) { root.deleteRecursively() }
        }
    }

    private val root: File get() = File(context.filesDir, FOLDER)

    /** Null when nobody is signed in. */
    private suspend fun <T> files(work: (folder: File) -> T): T? = one.withLock {
        val user = auth.user.value
        val account = user.accountId?.takeUnless { user === gone } ?: return null
        withContext(Dispatchers.IO) { work(File(root, account)) }
    }

    private fun file(folder: File, name: String) = File(folder, "${name.filter { it.isLetterOrDigit() || it == '-' }}.txt")

    private fun save(folder: File, name: String, text: String) {
        folder.mkdirs()
        val file = AtomicFile(file(folder, name))
        var stream: FileOutputStream? = null
        try {
            stream = file.startWrite()
            stream.write(text.encodeToByteArray())
            file.finishWrite(stream)
        } catch (e: IOException) {
            Log.w("ReplayChess", "A text was not saved: ${e.javaClass.simpleName}")
            stream?.let(file::failWrite)
        }
    }

    private companion object {
        const val FOLDER = "person"
    }
}
