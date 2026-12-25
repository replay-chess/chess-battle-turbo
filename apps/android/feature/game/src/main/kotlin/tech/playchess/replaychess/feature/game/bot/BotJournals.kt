package tech.playchess.replaychess.feature.game.bot

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.service.SignOutStep
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** Where the journals of the bot games that the server knows are kept. One place per account. */
internal interface BotJournals {
    /** Null when there is none, or it cannot be read. */
    suspend fun read(ref: String): BotJournal?

    /** A failure is not reported: the game goes on, and the server has the checkpoints. */
    suspend fun write(ref: String, journal: BotJournal)

    suspend fun remove(ref: String)

    /** The games with a journal, readable or not. */
    suspend fun refs(): List<String>
}

/** One small file per game, in a folder per account. A sign-out deletes all of them. */
@Singleton
internal class BotJournalFiles @Inject constructor(
    @ApplicationContext private val context: Context,
    private val auth: AuthProvider,
) : BotJournals, SignOutStep {
    private val one = Mutex()

    override suspend fun read(ref: String): BotJournal? = files { folder ->
        try {
            BotJournal.decode(file(folder, ref).readFully().decodeToString())
        } catch (_: IOException) {
            null
        }
    }

    override suspend fun write(ref: String, journal: BotJournal) {
        files { folder ->
            folder.mkdirs()
            val file = file(folder, ref)
            var stream: FileOutputStream? = null
            try {
                stream = file.startWrite()
                stream.write(journal.encode().encodeToByteArray())
                file.finishWrite(stream)
            } catch (e: IOException) {
                Log.w("ReplayChess", "A bot game was not saved: ${e.javaClass.simpleName}")
                stream?.let(file::failWrite)
            }
        }
    }

    override suspend fun remove(ref: String) {
        files { folder -> file(folder, ref).delete() }
    }

    override suspend fun refs(): List<String> =
        files { folder -> folder.listFiles().orEmpty().filter { it.extension == "json" }.map { it.nameWithoutExtension }.sorted() }.orEmpty()

    override suspend fun onSignOut() {
        one.withLock { withContext(Dispatchers.IO) { root.deleteRecursively() } }
    }

    private val root: File get() = File(context.filesDir, FOLDER)

    /** Null when nobody is signed in: a screen that still lives must not bring a file back. */
    private suspend fun <T> files(work: (folder: File) -> T): T? = one.withLock {
        val account = auth.user.value.accountId ?: return null
        withContext(Dispatchers.IO) { work(File(root, account)) }
    }

    /** References are letters and digits. */
    private fun file(folder: File, ref: String) = AtomicFile(File(folder, "${ref.filter { it.isLetterOrDigit() || it in "-_" }}.json"))

    private companion object {
        const val FOLDER = "bot-journals"
    }
}
