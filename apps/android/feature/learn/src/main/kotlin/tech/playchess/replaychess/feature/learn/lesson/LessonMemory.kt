package tech.playchess.replaychess.feature.learn.lesson

import android.content.Context
import androidx.core.content.edit
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.data.service.SignOutStep
import javax.inject.Inject
import javax.inject.Singleton

/**
 * What a member did in a lesson that the server may not know yet: the hints used on moves that are still open, and the run
 * itself while its events wait for a connection.
 */
@Serializable
internal data class LessonMemory(
    val contentVersion: Int,
    /** Plies. */
    val hinted: Set<Int> = emptySet(),
    val lastPly: Int? = null,
    val isCompleted: Boolean = false,
    /** Ply to `CheckpointOutcome.wire`. */
    val results: Map<Int, String> = emptyMap(),
) {
    companion object {
        fun of(run: LessonRun): LessonMemory = LessonMemory(
            contentVersion = run.script.contentVersion,
            hinted = run.hintedPlies,
            lastPly = run.ply.takeIf { !run.isCompleted },
            isCompleted = run.isCompleted,
            results = run.results.mapValues { it.value.wire },
        )
    }
}

/** Keeps a [LessonMemory] for each person and lesson. */
internal interface LessonMemories {
    suspend fun read(person: String, lesson: String): LessonMemory?

    /** Null forgets it. */
    fun write(person: String, lesson: String, memory: LessonMemory?)
}

/** On this phone only: the file is not in a backup, and signing out empties it. */
@Singleton
internal class LessonMemoryFile @Inject constructor(@ApplicationContext private val context: Context) : LessonMemories, SignOutStep {
    private val file by lazy { context.getSharedPreferences("lesson_memory", Context.MODE_PRIVATE) }

    override suspend fun read(person: String, lesson: String): LessonMemory? = withContext(Dispatchers.IO) {
        file.getString("$person/$lesson", null)?.let { runCatching { format.decodeFromString<LessonMemory>(it) }.getOrNull() }
    }

    override fun write(person: String, lesson: String, memory: LessonMemory?) = file.edit {
        val name = "$person/$lesson"
        if (memory == null) remove(name) else putString(name, format.encodeToString(memory))
    }

    override suspend fun onSignOut() = withContext(Dispatchers.IO) { file.edit(commit = true) { clear() } }

    private companion object {
        val format = Json { ignoreUnknownKeys = true }
    }
}
