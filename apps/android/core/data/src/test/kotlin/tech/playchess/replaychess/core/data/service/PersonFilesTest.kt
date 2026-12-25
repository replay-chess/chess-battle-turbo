package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.application
import java.io.File

@RunWith(RobolectricTestRunner::class)
class PersonFilesTest {
    private val auth = FakeAuth()
    private val files = PersonFolder(application, auth)
    private val folder = File(application.filesDir, "person")

    @Test
    fun `a text is there after a restart until it is removed`() = runTest {
        assertNull(files.read("coach-draft"))
        files.write("coach-draft", "Why not 18.Nd5?")
        assertEquals("Why not 18.Nd5?", PersonFolder(application, auth).read("coach-draft"))
        files.write("coach-draft", null)
        assertNull(files.read("coach-draft"))
    }

    @Test
    fun `every account has its own texts and a sign-out deletes them`() = runTest {
        files.write("coach-draft", "Anna’s question")
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        assertNull(files.read("coach-draft"))

        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        assertEquals("Anna’s question", files.read("coach-draft"))
        files.onSignOut()
        // The coach screen is still there and saves once more.
        files.write("coach-draft", "Anna’s question")
        assertFalse(folder.exists())

        auth.user.value = AuthUser.None
        files.write("coach-draft", "nobody")
        assertFalse(folder.exists())
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        assertNull(files.read("coach-draft"))
        files.write("coach-draft", "again")
        assertEquals("again", files.read("coach-draft"))
    }
}
