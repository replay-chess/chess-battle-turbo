package tech.playchess.replaychess.feature.settings

import android.app.Application
import android.net.Uri
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import app.cash.turbine.test
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.ContactMessage
import tech.playchess.replaychess.core.data.model.ContactTopic
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.WeaknessTimeClass
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.feature.settings.account.DeleteAccount
import tech.playchess.replaychess.feature.settings.account.EmailForm
import tech.playchess.replaychess.feature.settings.account.PasswordForm
import tech.playchess.replaychess.feature.settings.account.UsernameForm
import tech.playchess.replaychess.feature.settings.account.UsernameHint
import tech.playchess.replaychess.feature.settings.notifications.NotificationsViewModel
import tech.playchess.replaychess.feature.settings.support.BlockedViewModel
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun failure(code: String, status: Int = 400, reason: String? = null, after: Int? = null) =
    ApiException(
        ApiError(code, status = status, details = reason?.let { JsonObject(mapOf("reason" to JsonPrimitive(it))) }, retryAfterSeconds = after),
    )

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class SettingsViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val world = World()
    private val api = world.api

    @BeforeTest fun start() = Dispatchers.setMain(dispatcher)

    @AfterTest fun stop() = Dispatchers.resetMain()

    private fun <T : ViewModel> TestScope.ready(model: T): T = model.also { advanceUntilIdle() }

    // Blocked players

    @Test
    fun `somebody is unblocked, and undo blocks again at the same place`() = runTest(dispatcher) {
        val model = world.blocked()
        model.load()
        val (sven, rick) = model.state.value.players!!
        model.messages.test {
            model.unblock(sven)
            model.unblock(sven)
            val message = awaitItem()
            assertEquals("salty_sven unblocked", message.text)
            assertEquals(listOf(rick), model.state.value.players)
            message.undo!! { error(it) }
            advanceUntilIdle()
            assertEquals(listOf(sven, rick), model.state.value.players)
            expectNoEvents()
        }
        // One tap too many sends nothing.
        val changes = api.sent.filter { it.path.startsWith("/api/me/blocks") }.map { it.method.name }
        assertEquals(listOf("GET", "DELETE", "POST"), changes)
        assertTrue(model.state.value.busy.isEmpty())
    }

    @Test
    fun `a failed unblock keeps the row`() = runTest(dispatcher) {
        val model = world.blocked()
        model.load()
        api.on("/api/me/blocks/salty_sven") { throw failure(ApiErrorCode.INTERNAL, 500) }
        model.messages.test {
            model.unblock(model.state.value.players!!.first())
            assertEquals("Couldn’t unblock salty_sven. Try again.", awaitItem().text)
        }
        assertEquals(2, model.state.value.players?.size)
    }

    // Contact

    @Test
    fun `a message carries name, address and the phone for a bug`() = runTest(dispatcher) {
        val model = ready(world.contact())
        assertEquals("knightowl_88@example.com", model.email.text)
        model.send()
        assertTrue(model.state.value.showsMissing && api.sentTo("/api/contact").isEmpty())
        model.message.setTextAndPlaceCursorAtEnd("The board is upside down.")
        model.setTopic(ContactTopic.Bug)
        api.on("/api/contact") { throw failure(ApiErrorCode.NETWORK) }
        model.send()
        advanceUntilIdle()
        assertTrue(model.state.value.problem!!.contains("nothing was lost"))
        model.send()
        advanceUntilIdle()
        val (first, second) = api.sentTo("/api/contact")
        // The same message once more: the server takes it once.
        assertEquals(first.idempotencyKey, second.idempotencyKey)
        model.message.setTextAndPlaceCursorAtEnd("The board is still upside down.")
        api.on("/api/contact") { JsonObject(mapOf("reference" to JsonPrimitive("RC-1"))) }
        model.send()
        advanceUntilIdle()
        assertNotEquals(first.idempotencyKey, api.sentTo("/api/contact").last().idempotencyKey)
        assertEquals("RC-1", model.state.value.sent?.reference)
        val body = RcJson.decodeFromJsonElement(ContactMessage.serializer(), api.sentTo("/api/contact").last().body!!)
        assertEquals("The board is still upside down.\n\n${model.device}", body.message)
        assertTrue(model.device.startsWith("ReplayChess 1.0.0 (12), Android "))
        model.another()
        assertNull(model.state.value.sent)
        assertEquals("", model.message.text.toString())
    }

    // Training

    @Test
    fun `changes are sent together after a pause`() = runTest(dispatcher) {
        val model = world.training()
        model.load()
        advanceUntilIdle()
        model.change { it.copy(bankDailyCap = 15) }
        advanceTimeBy(200)
        model.change { it.copy(releaseHour = 9) }
        assertEquals(15, model.state.value.plan?.bankDailyCap)
        advanceTimeBy(300)
        assertEquals(0, api.sent.count { it.method.name == "PATCH" })
        advanceTimeBy(200)
        runCurrent()
        val sent = api.sent.single { it.method.name == "PATCH" }
        assertEquals(setOf("bankDailyCap", "releaseHour"), (sent.body as JsonObject).filterValues { it != JsonNull }.keys)
        assertTrue(model.state.value.showsSaved)
        advanceUntilIdle()
        assertFalse(model.state.value.showsSaved)
    }

    @Test
    fun `fewer positions than new ones takes the new ones down`() = runTest(dispatcher) {
        val model = world.training()
        model.load()
        advanceUntilIdle()
        model.change { it.copy(newPerDay = 10) }
        model.change { it.copy(bankDailyCap = 5) }
        assertEquals(5, model.state.value.plan?.newPerDay)
    }

    @Test
    fun `a refused change goes back`() = runTest(dispatcher) {
        val model = world.training()
        model.load()
        advanceUntilIdle()
        api.on("/api/train/prefs") { throw failure(ApiErrorCode.VALIDATION_FAILED, 422) }
        model.change { it.copy(newPerDay = 10) }
        advanceUntilIdle()
        assertEquals(5, model.state.value.plan?.newPerDay)
        assertEquals("Use no more than 10.", model.state.value.capProblem)
        api.on("/api/train/prefs") { throw failure(ApiErrorCode.NETWORK) }
        model.change { it.copy(autoGrade = false) }
        advanceUntilIdle()
        assertEquals("Couldn’t save your training settings. Try again.", model.problems.first())
        assertEquals(true, model.state.value.plan?.autoGrade)
    }

    @Test
    fun `the weakness profile keeps one speed and waits when the server says so`() = runTest(dispatcher) {
        val model = world.training()
        model.load()
        advanceUntilIdle()
        val scope = assertNotNull(model.state.value.scope)
        scope.speeds.forEach(model::toggle)
        assertEquals(1, model.state.value.scope?.speeds?.size)
        model.toggle(WeaknessTimeClass.Bullet)
        model.setMonths(3)
        model.recompute()
        advanceUntilIdle()
        assertTrue(model.state.value.scope!!.isUpdated)
        api.on("/api/train/weakness/recompute") { throw failure(ApiErrorCode.RATE_LIMITED, 429, after = 540) }
        model.recompute()
        advanceUntilIdle()
        assertEquals(world.clock.now + 540_000, model.state.value.scope?.retryAt)
        assertFalse(model.state.value.scope!!.isUpdated)
    }

    // Notifications

    @Test
    fun `a test goes to the Android phones only`() = runTest(dispatcher) {
        val model = world.notifications()
        model.appeared()
        advanceUntilIdle()
        assertEquals("Europe/London", model.state.value.zone)
        model.test()
        advanceUntilIdle()
        assertEquals(1, api.sent.count { it.path.endsWith("/test") })
        assertEquals("Test sent. It should arrive in a few seconds.", model.state.value.testNote)
        api.on("/api/me/push-subscriptions") { throw failure(ApiErrorCode.RATE_LIMITED, 429, after = 61) }
        model.test()
        advanceUntilIdle()
        assertEquals("That was the last test for now. Try again in 2 minutes.", model.state.value.testNote)
        model.turnOff()
        assertTrue(world.prefs.device.value.pushOff)
        assertNull(model.state.value.testNote)
    }

    @Test
    fun `push that cannot be turned on says so, and the zone question rests a month`() = runTest(dispatcher) {
        world.push.works = false
        val model = world.notifications()
        model.turnOn()
        advanceUntilIdle()
        assertTrue(model.state.value.didFail)
        model.keepZone()
        assertNull(NotificationsViewModel.askedZone("Europe/London", world.prefs.device.value, world.clock.now, "Asia/Kolkata"))
        assertNotNull(NotificationsViewModel.askedZone("Europe/London", world.prefs.device.value, world.clock.now + 31L * 86_400_000, "Asia/Kolkata"))
    }

    // Connected accounts

    @Test
    fun `an account of Chess-com is looked up, then linked`() = runTest(dispatcher) {
        val model = ready(world.connected())
        model.name.setTextAndPlaceCursorAtEnd("not a name")
        model.lookUp()
        assertNotNull(model.state.first { it.chessCom.error != null }.chessCom.error)
        model.name.setTextAndPlaceCursorAtEnd("https://www.chess.com/member/knightowl_88")
        model.lookUp()
        advanceUntilIdle()
        assertNotNull(model.state.value.chessCom.found)
        model.link()
        advanceUntilIdle()
        assertNull(model.state.value.chessCom.found)
        assertEquals(1, api.sent.count { it.path == "/api/accounts/chesscom" && it.method.name == "POST" })
    }

    @Test
    fun `Lichess comes back with a code, or without`() = runTest(dispatcher) {
        val model = world.connected()
        backgroundScope.launch { model.follow() }
        advanceUntilIdle()
        val context = ApplicationProvider.getApplicationContext<Application>()
        world.lichess.error = "access_denied"
        model.connectLichess(context)
        advanceUntilIdle()
        assertNotNull(model.state.value.lichess.error)
        assertTrue(api.sentTo("/api/accounts/lichess/exchange").isEmpty())
        world.lichess.error = null
        model.connectLichess(context)
        advanceUntilIdle()
        assertNull(model.state.value.lichess.error)
        assertEquals(1, api.sentTo("/api/accounts/lichess/exchange").size)
        // Nothing of the sign-in stays behind.
        assertNull(world.returns.pending.value)
    }

    @Test
    fun `disconnecting can delete the games`() = runTest(dispatcher) {
        val model = ready(world.connected())
        model.accounts.load()
        runCurrent()
        var gone = 0
        model.unlink(AccountProvider.Lichess, deleteGames = true) { gone++ }
        // One tap too many sends nothing.
        model.unlink(AccountProvider.Lichess, deleteGames = true) { gone++ }
        assertTrue(model.state.first { it.isUnlinking }.isUnlinking)
        advanceUntilIdle()
        assertEquals("Lichess disconnected. Imported games are being removed.", model.messages.first().text)
        assertEquals(1, gone)
        assertEquals(1, api.sentTo("/api/accounts/lichess").size)
        assertEquals("1", api.sentTo("/api/accounts/lichess").last().query.toMap()["deleteGames"])
        assertNull(model.state.first { it.account(AccountProvider.Lichess) == null }.account(AccountProvider.Lichess))
        api.on("/api/accounts/chesscom") { throw failure(ApiErrorCode.INTERNAL, 500) }
        model.unlink(AccountProvider.ChessCom, deleteGames = false) { gone++ }
        advanceUntilIdle()
        assertEquals("Couldn’t disconnect Chess.com. Try again.", model.messages.first().text)
        assertEquals(1, gone)
        assertFalse(model.state.value.isUnlinking)
        assertNotNull(model.state.value.account(AccountProvider.ChessCom))
    }

    // Account

    @Test
    fun `a new address needs the right code and a confirmation`() = runTest(dispatcher) {
        var done: String? = null
        world.security.needsStepUp = true
        val form = EmailForm(backgroundScope, world.security, world.stepUp, { "old@example.com" }) { done = it }
        form.address.setTextAndPlaceCursorAtEnd("old@example.com")
        form.send()
        assertEquals("That is already your email.", form.problem)
        form.address.setTextAndPlaceCursorAtEnd("taken@example.com")
        form.send()
        runCurrent()
        assertEquals("That email is already used by another account.", form.problem)
        assertEquals(listOf("change your email"), world.stepUp.purposes)
        form.address.setTextAndPlaceCursorAtEnd("new@example.com")
        form.send()
        runCurrent()
        assertEquals("new@example.com", form.sentTo)
        assertEquals(EmailForm.RESEND_SECONDS, form.resendIn)
        form.code.setTextAndPlaceCursorAtEnd("111111")
        form.confirm()
        runCurrent()
        assertEquals("That code didn’t work. Check it or resend.", form.problem)
        assertEquals("", form.code.text.toString())
        form.code.setTextAndPlaceCursorAtEnd("424242")
        form.confirm()
        runCurrent()
        assertEquals("new@example.com", done)
        form.close()
    }

    @Test
    fun `a password is changed with the current one`() = runTest(dispatcher) {
        var done = false
        val form = PasswordForm(backgroundScope, world.security, world.stepUp) { done = true }
        assertFalse(form.canSave)
        form.current.setTextAndPlaceCursorAtEnd("wrong")
        form.new.setTextAndPlaceCursorAtEnd("password1")
        form.repeated.setTextAndPlaceCursorAtEnd("password1")
        form.save()
        runCurrent()
        assertEquals(PasswordForm.Field.Current, form.problem?.field)
        form.current.setTextAndPlaceCursorAtEnd("correct horse")
        form.save()
        runCurrent()
        assertEquals(PasswordForm.Field.New, form.problem?.field)
        form.new.setTextAndPlaceCursorAtEnd("battery staple")
        form.repeated.setTextAndPlaceCursorAtEnd("battery staple")
        form.save()
        runCurrent()
        assertTrue(done)
        form.close()
        assertEquals("", form.new.text.toString())
    }

    @Test
    fun `a username is looked up while it is typed`() = runTest(dispatcher) {
        var saved: String? = null
        val form = UsernameForm(backgroundScope, api, "knightowl_88") { saved = it.username }
        runCurrent()
        assertEquals(UsernameHint.Current, form.hint)
        val hints = mapOf(
            "ab" to UsernameHint.Rule, "_abc" to UsernameHint.Invalid, "admin" to UsernameHint.Reserved, "night_owl" to UsernameHint.Free,
        )
        for ((name, hint) in hints) {
            form.typed.setTextAndPlaceCursorAtEnd(name)
            Snapshot.sendApplyNotifications()
            advanceTimeBy(1_000)
            assertEquals(hint, form.hint, name)
        }
        form.save()
        runCurrent()
        assertNotNull(saved)
    }

    @Test
    fun `an account is deleted for its typed name and a confirmation`() = runTest(dispatcher) {
        val model = DeleteAccount(backgroundScope, api, world.session, world.stepUp)
        runCurrent()
        assertIs<DeleteAccount.State.Ready>(model.state)
        model.delete()
        assertTrue(api.sentTo("/api/me").none { it.method.name == "DELETE" })
        model.typed.setTextAndPlaceCursorAtEnd("Knightowl_88")
        assertFalse(model.matches)
        model.typed.setTextAndPlaceCursorAtEnd("knightowl_88")
        assertTrue(model.matches)

        // The server wants a fresh proof, and the person closes that sheet: nothing is deleted.
        var asked = 0
        api.on("/api/me") {
            asked++
            throw failure(ApiErrorCode.REVERIFICATION_REQUIRED, 403)
        }
        world.stepUp.answer = StepUpAnswer.Cancelled
        model.delete()
        runCurrent()
        assertEquals("You didn’t confirm it’s you, so nothing changed.", model.problem)
        assertEquals(1, asked)
        assertIs<SessionState.SignedIn>(world.session.state.value)

        world.stepUp.answer = StepUpAnswer.Confirmed
        api.on("/api/me") {
            if (asked++ == 1) throw failure(ApiErrorCode.REVERIFICATION_REQUIRED, 403)
            JsonObject(mapOf("emailMasked" to JsonPrimitive("k••@example.com")))
        }
        model.delete()
        runCurrent()
        assertEquals("k••@example.com", assertIs<DeleteAccount.State.Deleted>(model.state).email)
        assertIs<SessionState.SignedIn>(world.session.state.value)
        advanceTimeBy(DeleteAccount.FAREWELL_MILLIS + 1)
        assertIs<SessionState.SignedOut>(world.session.state.value)
    }

    @Test
    fun `a change made right before the page is left still arrives`() = runTest(dispatcher) {
        val training = world.training()
        training.load()
        val connected = ready(world.connected())
        connected.accounts.load()
        val account = world.account()
        account.profile.load()
        advanceUntilIdle()
        training.change { it.copy(bankDailyCap = 20) }
        connected.setAutoImport(AccountProvider.Lichess, false)
        connected.unlink(AccountProvider.ChessCom, deleteGames = false) {}
        account.setVisibility(ProfileVisibility.Private)
        listOf(training, connected, account).forEach { it.viewModelScope.cancel() }
        advanceUntilIdle()
        val changes = api.sent.filter { it.method.name != "GET" }.map { "${it.method.name} ${it.path}" }
        assertEquals(
            setOf("PATCH /api/train/prefs", "PATCH /api/accounts/lichess", "DELETE /api/accounts/chesscom", "PATCH /api/me/profile"), changes.toSet(),
        )
    }

    @Test
    fun `an undo that fails after the page has gone says so`() = runTest(dispatcher) {
        val model = world.blocked()
        model.load()
        val message = model.messages.let { messages ->
            model.unblock(model.state.value.players!!.first())
            messages.first()
        }
        model.viewModelScope.cancel()
        api.on("/api/me/blocks") { throw failure(ApiErrorCode.NETWORK) }
        var problem: String? = null
        message.undo!! { problem = it }
        advanceUntilIdle()
        assertEquals("Couldn’t block salty_sven again. Try it on their profile.", problem)
    }

    @Test
    fun `a lost answer is not told as nothing deleted`() = runTest(dispatcher) {
        val model = DeleteAccount(backgroundScope, api, world.session, world.stepUp)
        runCurrent()
        api.on("/api/me") { throw failure(ApiErrorCode.TIMEOUT) }
        model.typed.setTextAndPlaceCursorAtEnd("knightowl_88")
        model.delete()
        runCurrent()
        assertEquals("The connection was lost, so we don’t know whether your account was deleted. Try again.", model.problem)
        // The name is another one now, or a game has begun.
        api.on("/api/me") { throw failure(ApiErrorCode.CONFLICT, 409, "confirm_mismatch") }
        model.delete()
        runCurrent()
        assertEquals("", model.typed.text.toString())
        assertTrue(model.problem!!.startsWith("Nothing was deleted."))
    }

    @Test
    fun `offline nothing is deleted`() = runTest(dispatcher) {
        val model = DeleteAccount(backgroundScope, api, world.session, world.stepUp)
        runCurrent()
        api.on("/api/me") { throw failure(ApiErrorCode.OFFLINE) }
        model.typed.setTextAndPlaceCursorAtEnd("knightowl_88")
        model.delete()
        runCurrent()
        assertTrue(model.problem!!.startsWith("You are offline, so nothing was deleted."))
        assertFalse(model.isBusy)
    }

    @Test
    fun `an export is asked for, prepared and saved`() = runTest(dispatcher) {
        val model = world.account()
        model.export.load()
        advanceUntilIdle()
        assertTrue(model.state.value.canRequestExport(model.now()))
        model.requestExport()
        advanceUntilIdle()
        assertTrue(model.state.value.isPreparing)
        assertFalse(model.state.value.canRequestExport(model.now()))
        val following = launch { model.followExport() }
        advanceUntilIdle()
        following.join()
        assertFalse(model.state.value.isPreparing)
        model.messages.test {
            model.saveExport(Uri.parse("content://files/1"))
            advanceUntilIdle()
            assertEquals("Your data is saved.", awaitItem().text)
        }
    }
}
