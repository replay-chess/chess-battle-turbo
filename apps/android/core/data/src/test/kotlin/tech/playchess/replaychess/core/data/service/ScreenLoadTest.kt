package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.PaymentIssue
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.model.PlanKey
import tech.playchess.replaychess.core.data.model.TrialState
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.testing.FakeApi
import tech.playchess.replaychess.core.data.testing.failure
import tech.playchess.replaychess.core.data.testing.json
import tech.playchess.replaychess.core.data.testing.noNetwork

@OptIn(ExperimentalCoroutinesApi::class)
class ScreenLoadTest {
    private var due = 1
    private val api = FakeApi { badges(due) }
    private val path = MeApi.badges().path

    private fun badges(due: Int): JsonElement = json("""{"bankDue": $due, "trainDot": false}""")

    private fun TestScope.screen(): ScreenLoad<Badges> =
        ScreenLoad(api, backgroundScope, { testScheduler.currentTime }) { MeApi.badges() }

    @Test
    fun `shows the copy of the phone first, then the answer`() = runTest {
        api.saved[path] = badges(7)
        val gate = CompletableDeferred<Unit>()
        api.answer = {
            gate.await()
            badges(3)
        }
        val load = screen()
        load.appeared()
        runCurrent()
        assertEquals(7, load.state.value.value?.bankDue)
        assertTrue(load.state.value.isLoading)
        gate.complete(Unit)
        runCurrent()
        assertEquals(3, load.state.value.value?.bankDue)
        assertFalse(load.state.value.isLoading)
    }

    @Test
    fun `a failed refresh keeps what is shown and says offline`() = runTest {
        val load = screen()
        load.load()
        api.answer = { throw noNetwork() }
        load.load()
        load.load()
        val state = load.state.value
        assertEquals(1, state.value?.bankDue)
        assertTrue(state.isOffline)
        assertEquals(2, state.failures)
        assertNull(LoadFailure.of(state, "your plan"))
        api.answer = { badges(4) }
        load.load()
        assertNull(load.state.value.error)
        assertEquals(0, load.state.value.failures)
    }

    @Test
    fun `events load at most once in 30 seconds and the last one counts`() = runTest {
        val load = screen()
        load.appeared()
        runCurrent()
        load.changed()
        runCurrent()
        assertEquals(2, api.sent.size)
        repeat(5) { load.changed() }
        due = 9
        advanceTimeBy(29_000)
        assertEquals(2, api.sent.size)
        advanceTimeBy(1_100)
        assertEquals(3, api.sent.size)
        assertEquals(9, load.state.value.value?.bankDue)
    }

    @Test
    fun `out of view nothing loads until it comes back`() = runTest {
        val load = screen()
        load.appeared()
        runCurrent()
        load.disappeared()
        load.changed()
        advanceTimeBy(60_000)
        assertEquals(1, api.sent.size)
        load.appeared()
        runCurrent()
        assertEquals(2, api.sent.size)
    }

    @Test
    fun `a fresh load drops the answer that is on its way`() = runTest {
        val old = CompletableDeferred<Unit>()
        api.answer = {
            old.await()
            badges(1)
        }
        val load = screen()
        load.appeared()
        runCurrent()
        api.answer = { badges(2) }
        load.load(fresh = true)
        old.complete(Unit)
        runCurrent()
        assertEquals(2, load.state.value.value?.bankDue)
        load.edit { it.copy(bankDue = 5) }
        assertEquals(5, load.state.value.value?.bankDue)
        load.reset()
        assertNull(load.state.value.response)
    }

    @Test
    fun `the words of a failure`() {
        fun words(code: String, status: Int = 0, failures: Int = 1, wait: Int? = null, id: String? = null) =
            LoadFailure.of(ApiError(code, status = status, retryAfterSeconds = wait, requestId = id), "your plan", failures)

        assertEquals("Needs a connection", words(ApiErrorCode.OFFLINE).title)
        assertTrue(words(ApiErrorCode.NETWORK).isOffline)
        assertEquals("Couldn’t load your plan", words(ApiErrorCode.INTERNAL, 500).title)
        assertEquals("Trying again usually fixes it.", words(ApiErrorCode.INTERNAL, 500).message)
        assertEquals(
            "Still not working. We’ve been notified and are looking at it.\nEvent ID 12345678",
            words(ApiErrorCode.INTERNAL, 500, failures = 2, id = "1234567890").message,
        )
        assertEquals("Still not working. Try again in a minute.", words(ApiErrorCode.NOT_FOUND, 404, failures = 2).message)
        assertEquals(12, words(ApiErrorCode.RATE_LIMITED, 429, wait = 12).waitSeconds)
        assertEquals("Still too slow. Try again in a minute.", words(ApiErrorCode.TIMEOUT, failures = 2).message)
    }

    @Test
    fun `the first failure has words`() = runTest {
        api.answer = { throw failure(500) }
        val load = screen()
        load.load()
        assertNotNull(LoadFailure.of(load.state.value, "your plan"))
    }

    @Test
    fun `the reason of the membership card`() {
        assertEquals(PaywallReason.TrialAvailable, Entitlement(MembershipState.None, trial = TrialState(eligible = true)).paywallReason)
        assertEquals(PaywallReason.TrialUsed, Entitlement(MembershipState.None, trial = TrialState(used = true)).paywallReason)
        assertEquals(PaywallReason.TrialUsed, Entitlement(MembershipState.Lapsed, trial = TrialState(used = true)).paywallReason)
        assertEquals(PaywallReason.Expired, Entitlement(MembershipState.Lapsed, planKey = PlanKey.Monthly).paywallReason)
        assertEquals(PaywallReason.Paused, Entitlement(MembershipState.Paused).paywallReason)
        assertEquals(
            PaywallReason.PaymentFailed,
            Entitlement(MembershipState.Lapsed, paymentIssue = PaymentIssue(PaymentIssueState.Expired)).paywallReason,
        )
        assertEquals(PaywallReason.Expired, ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, details = json("""{"reason":"expired"}""")).paywallReason)
        assertNull(ApiError(ApiErrorCode.INTERNAL).paywallReason)
    }
}
