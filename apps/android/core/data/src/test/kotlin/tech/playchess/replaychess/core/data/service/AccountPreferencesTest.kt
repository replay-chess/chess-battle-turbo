package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.withLeaves
import tech.playchess.replaychess.core.data.store.AccountFile
import tech.playchess.replaychess.core.data.store.DeviceFile
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork
import tech.playchess.replaychess.core.data.testing.textStore

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class AccountPreferencesTest {
    /** A server that merges, as the real one does. */
    private var stored = json("""{"board":{"theme":"sage"}}""")
    private var version = 3
    private var broken: (() -> Exception)? = null
    private val auth = FakeAuth()

    private val api = FakeApi { request ->
        broken?.let { throw it() }
        if (request.method == HttpMethod.PATCH) {
            stored = stored.withLeaves(patchOf(request))
            version++
        }
        json("""{"prefs":$stored,"version":$version}""")
    }

    private fun patchOf(request: ApiRequest<*>): JsonObject = request.body!!.jsonObject.getValue("patch").jsonObject

    private val patches: List<JsonObject> get() = api.sent.filter { it.method == HttpMethod.PATCH }.map(::patchOf)

    private class Files(scope: TestScope) {
        val accounts = AccountFile(textStore(scope.backgroundScope))
        val device = DeviceFile(textStore(scope.backgroundScope))
    }

    private fun TestScope.open(files: Files = Files(this)) =
        AccountPreferences(api, auth, files.accounts, files.device, backgroundScope).also { runCurrent() }

    @Test
    fun `a change shows at once and goes out alone after half a second`() = runTest {
        val store = open()
        store.refresh()
        assertEquals(BoardTheme.Sage, store.preferences.value.board.theme)
        store.update { it.copy(board = it.board.copy(autoQueen = true)) }
        assertTrue(store.preferences.value.board.autoQueen)
        assertEquals(PreferencesSync.Saving, store.sync.value)
        advanceTimeBy(400)
        store.update { it.copy(sound = it.sound.copy(volume = 20)) }
        advanceTimeBy(499)
        assertTrue(patches.isEmpty())
        advanceTimeBy(2)
        assertEquals(listOf(json("""{"board":{"autoQueen":true},"sound":{"volume":20}}""")), patches)
        assertEquals(JsonPrimitive(3), api.sent.last().body!!.jsonObject["baseVersion"])
        assertEquals(PreferencesSync.Saved, store.sync.value)
        advanceTimeBy(2_601)
        assertEquals(PreferencesSync.Idle, store.sync.value)
        assertEquals(BoardTheme.Sage, store.preferences.value.board.theme)
    }

    @Test
    fun `only what the server takes is sent`() = runTest {
        val store = open()
        store.update {
            it.copy(
                ai = it.ai.copy(permission = AiPermission.Allowed, version = 1, at = "2026-12-24T18:30:00.000Z"),
                notifications = it.notifications.copy(quietHours = it.notifications.quietHours.copy(enabled = false, start = "21:00")),
            )
        }
        store.flush()
        store.update { it.copy(ai = it.ai.copy(permission = AiPermission.Declined)) }
        store.update { it.copy(play = it.play.copy(tc = "5+3")) }
        store.update { it.copy(play = it.play.copy(tc = null)) }
        store.flush()
        assertEquals(
            listOf(
                json("""{"notifications":{"quietHours":{"enabled":false}},"ai":{"permission":"allowed","version":1}}"""),
                json("""{"ai":{"permission":"declined","version":1},"play":{"tc":null}}"""),
            ),
            patches,
        )
        assertEquals(JsonNull, patches.last().getValue("play").jsonObject["tc"] as JsonElement)
    }

    @Test
    fun `offline it tries four times, keeps the change over a restart and sends it later`() = runTest {
        val files = Files(this)
        val store = open(files)
        broken = ::noNetwork
        store.update { it.copy(board = it.board.copy(theme = BoardTheme.Walnut)) }
        advanceTimeBy(500 + 1_000 + 3_000 + 9_000 + 10)
        assertEquals(4, api.sent.size)
        assertEquals(PreferencesSync.LocalOnly, store.sync.value)

        broken = null
        val restarted = open(files)
        assertEquals(BoardTheme.Walnut, restarted.preferences.value.board.theme)
        advanceTimeBy(501)
        assertEquals(json("""{"board":{"theme":"walnut"}}"""), patches.last())
        assertEquals(JsonPrimitive("walnut"), stored.getValue("board").jsonObject["theme"])
    }

    @Test
    fun `a change during a request is not lost`() = runTest {
        val store = open()
        val gate = CompletableDeferred<Unit>()
        val plain = api.answer
        api.answer = { request ->
            if (request.method == HttpMethod.PATCH && api.sent.size == 1) gate.await()
            plain(request)
        }
        store.update { it.copy(sound = it.sound.copy(volume = 10)) }
        advanceTimeBy(501)
        store.update { it.copy(sound = it.sound.copy(volume = 90)) }
        gate.complete(Unit)
        advanceTimeBy(501)
        assertEquals(90, store.preferences.value.sound.volume)
        assertEquals(listOf(10, 90).map { json("""{"sound":{"volume":$it}}""") }, patches)
    }

    @Test
    fun `a patch the server refuses is given up, and later ones go through`() = runTest {
        val store = open()
        broken = { failure(400) }
        store.update { it.copy(sound = it.sound.copy(volume = 10)) }
        store.flush()
        assertEquals(60, store.preferences.value.sound.volume)
        assertEquals(PreferencesSync.Idle, store.sync.value)
        broken = null
        store.update { it.copy(sound = it.sound.copy(volume = 20)) }
        store.flush()
        assertEquals(json("""{"sound":{"volume":20}}"""), patches.last())
        assertEquals(20, store.preferences.value.sound.volume)
    }

    @Test
    fun `each account has its own, and nothing is sent for the other one`() = runTest {
        val store = open()
        broken = ::noNetwork
        store.update { it.copy(sound = it.sound.copy(volume = 10)) }
        runCurrent()
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        broken = null
        runCurrent()
        assertEquals(60, store.preferences.value.sound.volume)
        advanceTimeBy(20_000)
        assertTrue(patches.isEmpty())
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        assertEquals(10, store.preferences.value.sound.volume)
        advanceTimeBy(501)
        assertEquals(FakeAuth.ANNA, api.sent.last().account)
        assertEquals(1, patches.size)
    }

    @Test
    fun `signed out changes stay here, and a sign-out leaves only the settings of the phone`() = runTest {
        val files = Files(this)
        val store = open(files)
        store.updateDevice { it.copy(pushOff = true) }
        store.refresh()
        store.forget(FakeAuth.ANNA)
        assertEquals(BoardTheme.Graphite, store.preferences.value.board.theme)
        auth.user.value = AuthUser.None
        runCurrent()
        api.sent.clear()
        store.update { it.copy(sound = it.sound.copy(volume = 5)) }
        advanceTimeBy(20_000)
        assertTrue(api.sent.isEmpty())

        val restarted = open(files)
        assertEquals(5, restarted.preferences.value.sound.volume)
        assertTrue(restarted.device.value.pushOff)
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        runCurrent()
        assertEquals("The data of the account was still there", BoardTheme.Graphite, restarted.preferences.value.board.theme)
    }

    @Test
    fun `an older answer never replaces a newer one`() = runTest {
        val store = open()
        store.refresh()
        store.refreshIfOlderThan(3)
        assertEquals(1, api.sent.size)
        store.refreshIfOlderThan(4)
        assertEquals(2, api.sent.size)
        version = 1
        stored = json("{}")
        store.refresh()
        assertEquals(BoardTheme.Sage, store.preferences.value.board.theme)
    }

    @Test
    fun `nothing is written before the account is known`() = runTest {
        auth.user.value = AuthUser.Loading()
        val store = open()
        var loaded = false
        backgroundScope.launch {
            store.awaitLoaded(FakeAuth.ANNA)
            loaded = true
        }
        store.update { it.copy(sound = it.sound.copy(volume = 7)) }
        advanceTimeBy(5_000)
        assertFalse(loaded)
        assertTrue(api.sent.isEmpty())
        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        advanceTimeBy(501)
        assertTrue(loaded)
        assertEquals(7, store.preferences.value.sound.volume)
        assertEquals(1, patches.size)
    }
}
