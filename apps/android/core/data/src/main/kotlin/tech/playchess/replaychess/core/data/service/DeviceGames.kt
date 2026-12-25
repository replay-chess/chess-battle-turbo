package tech.playchess.replaychess.core.data.service

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.Storage
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.RcJson
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/** What a bot game on this phone starts from, and how far it is. */
@Serializable
data class DeviceGame(
    /** See [DeviceGames.isDeviceGame]. */
    val ref: String,
    val startFen: String,
    /** The person's colour; the bot has the other one. */
    val human: Side,
    /** 400 to 2200. */
    val botElo: Int,
    /** Null: no clock. */
    val clock: ClockSeconds?,
    /** Server time, in epoch milliseconds. */
    val startedAt: Long,
    /** Null: nobody has moved yet. */
    val journal: BotJournal? = null,
) {
    /** The end stands in the journal, where a game of the server waits to be sent. */
    val hasEnded: Boolean get() = journal?.pendingComplete != null

    val changedAt: Long get() = journal?.updatedAt ?: startedAt
}

/**
 * Bot games of somebody without a membership (ruling R22): they live on this phone, the server never hears of them, and they
 * are gone after a sign-out.
 *
 * The Play hub calls [start] and opens `AppRoute.Game(game.ref)`. The game screen sees by [isDeviceGame] that it must not ask
 * the server or the socket, reads the game with [game] and saves its journal after every change with [save].
 */
interface DeviceGames {
    suspend fun start(startFen: String, human: Side, botElo: Int, clock: ClockSeconds?): DeviceGame

    /** Null when there is none, for example after a sign-out. */
    suspend fun game(ref: String): DeviceGame?

    /** Does nothing for a game that is not there any more. */
    suspend fun save(ref: String, journal: BotJournal)

    suspend fun remove(ref: String)

    /** The last played one that is not over. */
    suspend fun unfinished(): DeviceGame?

    companion object {
        /** No reference of the server begins like this. */
        private const val PREFIX = "device-"

        fun isDeviceGame(ref: String): Boolean = ref.startsWith(PREFIX)

        internal fun newRef(): String = PREFIX + UUID.randomUUID()
    }
}

/** One small file per game, in a folder per account. */
@Singleton
internal class DeviceGameFiles @Inject constructor(
    @Storage private val context: Context,
    private val auth: AuthProvider,
    private val clock: ServerClock,
) : DeviceGames, SignOutStep {
    private val one = Mutex()

    override suspend fun start(startFen: String, human: Side, botElo: Int, clock: ClockSeconds?): DeviceGame {
        val game = DeviceGame(DeviceGames.newRef(), startFen, human, botElo, clock, startedAt = this.clock.nowMillis())
        files { folder ->
            write(folder, game)
            all(folder).sortedByDescending(DeviceGame::changedAt).drop(MOST_GAMES).forEach { file(folder, it.ref).delete() }
        }
        return game
    }

    override suspend fun game(ref: String): DeviceGame? = files { read(file(it, ref)) }

    override suspend fun save(ref: String, journal: BotJournal) {
        files { folder -> read(file(folder, ref))?.let { write(folder, it.copy(journal = journal)) } }
    }

    override suspend fun remove(ref: String) {
        files { AtomicFile(file(it, ref)).delete() }
    }

    override suspend fun unfinished(): DeviceGame? = files { folder -> all(folder).filter { !it.hasEnded }.maxByOrNull(DeviceGame::changedAt) }

    override suspend fun onSignOut() {
        one.withLock { withContext(Dispatchers.IO) { root.deleteRecursively() } }
    }

    private val root: File get() = File(context.filesDir, FOLDER)

    /** Null when nobody is signed in. */
    private suspend fun <T> files(work: (folder: File) -> T): T? = one.withLock {
        val account = auth.user.value.accountId ?: return null
        withContext(Dispatchers.IO) { work(File(root, account)) }
    }

    private fun file(folder: File, ref: String) = File(folder, "${ref.filter { it.isLetterOrDigit() || it == '-' }}.json")

    private fun all(folder: File): List<DeviceGame> =
        folder.listFiles().orEmpty().filter { it.extension == "json" }.mapNotNull(::read)

    /** A damaged file counts as no game. */
    private fun read(file: File): DeviceGame? = try {
        RcJson.decodeFromString(DeviceGame.serializer(), AtomicFile(file).readFully().decodeToString())
    } catch (_: IOException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    /** A full phone does not stop the game: it goes on without being saved. */
    private fun write(folder: File, game: DeviceGame) {
        folder.mkdirs()
        val file = AtomicFile(file(folder, game.ref))
        var stream: FileOutputStream? = null
        try {
            stream = file.startWrite()
            stream.write(RcJson.encodeToString(DeviceGame.serializer(), game).encodeToByteArray())
            file.finishWrite(stream)
        } catch (e: IOException) {
            Log.w("ReplayChess", "A bot game was not saved: ${e.javaClass.simpleName}")
            stream?.let(file::failWrite)
        }
    }

    private companion object {
        const val FOLDER = "bot-games"

        /** Older ones are deleted when a new one starts. */
        const val MOST_GAMES = 20
    }
}
