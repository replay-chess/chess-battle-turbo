package tech.playchess.replaychess.core.data.purchase

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.PlanKey
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpAnswer
import tech.playchess.replaychess.core.data.service.StepUpCancelled
import tech.playchess.replaychess.core.data.service.confirmed
import tech.playchess.replaychess.core.data.testing.failure
import java.time.Instant
import java.time.ZoneId

class StoreWordsTest {
    private val now = Instant.parse("2026-12-24T18:30:00Z")
    private val london = ZoneId.of("Europe/London")
    private fun offer(plan: StorePlan, trial: Boolean = true) =
        StoreOffer.of(FixtureStore.PRODUCTS.first { it.plan == plan }.let { if (trial) it else it.copy(trialDays = null) }, now, london)

    @Test
    fun `a trial says when the first charge comes and how much it is`() {
        val month = offer(StorePlan.Monthly)
        assertEquals("Start 7-Day Free Trial", month.button)
        assertEquals("Then $5.00 a month from 31 December, unless you cancel before.", month.short)
        assertEquals(
            "Nothing is charged today. Google Play charges $5.00 on 31 December, then every month, unless you cancel before. " +
                "Free trials are offered by Google Play, one per person.",
            month.terms,
        )
        assertTrue("every year" in offer(StorePlan.Yearly).terms)
        // The day in the person's own zone.
        assertTrue("1 January" in StoreOffer.of(FixtureStore.PRODUCTS[0], now, ZoneId.of("Asia/Tokyo")).short)
    }

    @Test
    fun `without a trial nothing is called free`() {
        for (plan in StorePlan.entries) {
            val offer = offer(plan, trial = false)
            val words = with(offer) { listOf(button, terms, short, note).joinToString() }
            assertFalse(words, "free" in words.lowercase())
            assertTrue(words, offer.price in words)
        }
        assertEquals("Get Lifetime Access", offer(StorePlan.Lifetime).button)
        assertEquals("About $4.17 a month", offer(StorePlan.Yearly).note)
    }

    @Test
    fun `the saving is counted from the store's prices`() {
        assertEquals("−17%", StoreOffer.saving(FixtureStore.PRODUCTS))
        assertNull(StoreOffer.saving(FixtureStore.PRODUCTS.drop(1)))
        assertNull(StoreOffer.saving(FixtureStore.PRODUCTS.map { if (it.plan == StorePlan.Yearly) it.copy(amountMicros = 60_000_000) else it }))
    }

    @Test
    fun `manage opens the subscription in Google Play`() {
        assertEquals(
            "https://play.google.com/store/account/subscriptions?sku=coaching&package=tech.playchess.app",
            playSubscriptionPage("tech.playchess.app", PlanKey.Monthly),
        )
    }

    @Test
    fun `every reason has its words, and a trial only when the store gives one`() {
        assertEquals("Start Free Trial", PaywallWords.of(PaywallReason.TrialAvailable, trialDays = 7).button)
        assertEquals("See Membership", PaywallWords.of(PaywallReason.TrialAvailable).button)
        assertEquals(
            "Renew to keep asking the coach. Your games, reviews and Mistake Bank are saved.",
            PaywallWords.of(PaywallReason.Expired, "asking the coach").message,
        )
        for (reason in PaywallReason.entries) assertFalse("free" in PaywallWords.of(reason).toString().lowercase())
    }

    private class Sheet(private val answer: StepUpAnswer) : StepUp {
        val asked = mutableListOf<String>()

        override suspend fun confirm(purpose: String): StepUpAnswer {
            asked += purpose
            return answer
        }
    }

    @Test
    fun `a confirmation runs the work once more`() = runBlocking {
        var runs = 0
        val sheet = Sheet(StepUpAnswer.Confirmed)
        val result = sheet.confirmed("delete your account") {
            if (runs++ == 0) throw failure(403, ApiErrorCode.REVERIFICATION_REQUIRED)
            "done"
        }
        assertEquals("done" to 2, result to runs)
        assertEquals(listOf("delete your account"), sheet.asked)
    }

    @Test
    fun `a closed sheet, no way to confirm and any other error end the work`() = runBlocking {
        val refused = failure(403, ApiErrorCode.REVERIFICATION_REQUIRED)
        val closed = runCatching { Sheet(StepUpAnswer.Cancelled).confirmed<Unit>("x") { throw refused } }.exceptionOrNull()
        assertTrue(closed is StepUpCancelled)
        assertEquals("You didn’t confirm it’s you, so nothing changed.", closed!!.message)
        assertEquals(refused, runCatching { Sheet(StepUpAnswer.Unavailable).confirmed<Unit>("x") { throw refused } }.exceptionOrNull())
        val sheet = Sheet(StepUpAnswer.Confirmed)
        val other = runCatching { sheet.confirmed<Unit>("x") { throw failure(500) } }.exceptionOrNull()
        assertEquals(500, (other as ApiException).error.status)
        assertTrue(sheet.asked.isEmpty())
    }
}
