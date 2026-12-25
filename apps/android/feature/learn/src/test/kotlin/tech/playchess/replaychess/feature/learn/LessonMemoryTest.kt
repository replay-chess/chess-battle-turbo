package tech.playchess.replaychess.feature.learn

import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import tech.playchess.replaychess.feature.learn.lesson.LessonMemory
import tech.playchess.replaychess.feature.learn.lesson.LessonMemoryFile
import kotlin.test.assertEquals
import kotlin.test.assertNull

@RunWith(RobolectricTestRunner::class)
class LessonMemoryTest {
    private val context get() = RuntimeEnvironment.getApplication()
    private val memory = LessonMemory(3, setOf(25), lastPly = 24, results = mapOf(21 to "hint"))

    @Test
    fun `it belongs to one person and one lesson, and signing out empties it`() = runBlocking {
        LessonMemoryFile(context).write("ann", "opera", memory)
        val file = LessonMemoryFile(context)
        assertEquals(memory, file.read("ann", "opera"))
        assertNull(file.read("ben", "opera"))
        assertNull(file.read("ann", "immortal"))

        file.onSignOut()
        assertNull(LessonMemoryFile(context).read("ann", "opera"))
    }

    @Test
    fun `a lesson that starts again forgets it, and a broken file is no memory`() = runBlocking {
        val file = LessonMemoryFile(context)
        file.write("ann", "opera", memory)
        file.write("ann", "opera", null)
        assertNull(file.read("ann", "opera"))

        context.getSharedPreferences("lesson_memory", 0).edit().putString("ann/opera", "{").commit()
        assertNull(file.read("ann", "opera"))
    }
}
