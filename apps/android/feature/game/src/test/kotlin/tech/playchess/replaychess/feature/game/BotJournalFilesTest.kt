package tech.playchess.replaychess.feature.game

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.game.Assists
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.feature.game.bot.BotJournalFiles
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@RunWith(RobolectricTestRunner::class)
class BotJournalFilesTest {
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val auth = FakeAuth()
    private val files = BotJournalFiles(app, auth)
    private val journal = BotJournal(
        rev = 2, moves = listOf("e2e4", "e7e5"), clocksMs = emptyList(), startedAt = NOW, assists = Assists(), updatedAt = NOW,
    )

    @Test
    fun `written, read, listed, removed`() = runTest {
        assertNull(files.read("a1"))
        files.write("a1", journal)
        files.write("b2", journal.copy(rev = 3))
        assertEquals(journal, files.read("a1"))
        assertEquals(listOf("a1", "b2"), files.refs())
        files.remove("a1")
        assertEquals(listOf("b2"), files.refs())
    }

    @Test
    fun `a broken file is no game`() = runTest {
        files.write("a1", journal)
        app.filesDir.walk().single { it.name == "a1.json" }.writeText("{")
        assertNull(files.read("a1"))
        assertEquals(listOf("a1"), files.refs())
    }

    @Test
    fun `each account sees its own, and a sign-out leaves nothing`() = runTest {
        files.write("a1", journal)
        auth.user.value = AuthUser.Known("user_ben")
        assertNull(files.read("a1"))
        files.write("b1", journal)
        auth.user.value = AuthUser.None
        files.write("c1", journal)
        files.onSignOut()
        assertTrue(File(app.filesDir, "bot-journals").walk().none(File::isFile))
        auth.user.value = AuthUser.Known("user_anna")
        assertNull(files.read("a1"))
    }
}
