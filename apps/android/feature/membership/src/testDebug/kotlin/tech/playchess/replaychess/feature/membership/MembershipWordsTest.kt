package tech.playchess.replaychess.feature.membership

import com.android.billingclient.api.ProductDetails
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.data.model.Membership
import tech.playchess.replaychess.core.data.model.MembershipActions
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.model.MembershipPause
import tech.playchess.replaychess.core.data.model.MembershipPlan
import tech.playchess.replaychess.core.data.model.MembershipTrial
import tech.playchess.replaychess.core.data.model.MembershipViewState
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.model.PaymentIssue
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.model.PaymentState
import tech.playchess.replaychess.core.data.model.PlanKey
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.feature.membership.manage.Leaving
import tech.playchess.replaychess.feature.membership.manage.MembershipAction
import tech.playchess.replaychess.feature.membership.manage.MembershipCopy
import tech.playchess.replaychess.feature.membership.store.offerToken
import tech.playchess.replaychess.feature.membership.store.toStoreProduct
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

@RunWith(RobolectricTestRunner::class)
class MembershipWordsTest {
    private val days = Days(Instant.parse("2026-12-24T18:30:00Z"), ZoneId.of("Asia/Kolkata"))
    private val all = MembershipActions(cancel = true, resume = true, keepYearly = true, pause = true, cancelPause = true, resumeNow = true)

    private fun membership(state: MembershipViewState, by: MembershipManager? = MembershipManager.Web) =
        Membership(state, MembershipPlan(PlanKey.Monthly), periodEnd = "2027-01-12T00:00:00Z", actions = all, managedBy = by)

    private fun copy(view: Membership, offers: Boolean = true) = MembershipCopy.of(view, days, offers, FixtureStore.PRODUCTS)

    @Test
    fun `a membership from the website has no price and can be left here`() {
        val copy = copy(membership(MembershipViewState.Active))
        assertEquals("Billed monthly", copy.line)
        assertEquals("Renews on 12 Jan 2027", copy.note)
        assertEquals(null to MembershipAction.Cancel, copy.main to copy.other)
        assertNull(copy.biller)
    }

    @Test
    fun `one from Google Play has its price and leads to Google Play only`() {
        for (state in MembershipViewState.entries - setOf(MembershipViewState.Expired, MembershipViewState.Free, MembershipViewState.Unknown)) {
            val copy = copy(membership(state, MembershipManager.GooglePlay))
            val main = if (state == MembershipViewState.Lifetime) null else MembershipAction.ManageInStore
            assertEquals(state.name, main to null, copy.main to copy.other)
            assertEquals("Billed by Google Play.", copy.biller)
        }
        assertEquals("$5.00 a month", copy(membership(MembershipViewState.Active, MembershipManager.GooglePlay)).line)
    }

    @Test
    fun `one from the App Store is only shown`() {
        val copy = copy(membership(MembershipViewState.Cancelling, MembershipManager.AppStore))
        assertEquals(null to null, copy.main to copy.other)
        assertTrue(copy.biller.orEmpty().startsWith("Billed by the App Store."))
    }

    @Test
    fun `the buttons of each state`() {
        val main = { state: MembershipViewState -> copy(membership(state)).main }
        assertEquals(MembershipAction.KeepTrial, main(MembershipViewState.TrialCancelled))
        assertEquals(MembershipAction.Resume, main(MembershipViewState.Cancelling))
        assertEquals(MembershipAction.KeepYearly, main(MembershipViewState.Switching))
        assertEquals(MembershipAction.Support, main(MembershipViewState.PastDue))
        assertEquals(MembershipAction.Renew, main(MembershipViewState.Expired))
        assertEquals(MembershipAction.SeePlans, main(MembershipViewState.Free))
        // R11: nothing leads to a purchase.
        assertNull(copy(membership(MembershipViewState.Expired), offers = false).main)
        assertNull(copy(membership(MembershipViewState.Free), offers = false).main)
        val ended = membership(MembershipViewState.Expired).copy(trial = MembershipTrial(used = true))
        assertEquals("Your free trial has been used. Your games, reviews and Mistake Bank are all still here.", copy(ended).note)
        assertEquals("Your games, reviews and Mistake Bank are all still here.", copy(ended, offers = false).note)
    }

    @Test
    fun `a trial counts its days`() {
        val trial = MembershipTrial(active = true, startedAt = "2026-12-22T18:30:00Z", endsAt = "2026-12-29T18:30:00Z", day = 3, daysLeft = 5)
        val copy = copy(membership(MembershipViewState.Trial).copy(trial = trial))
        assertEquals("Trial · 5 days left", copy.line)
        assertEquals(MembershipCopy.Strip(3, 7, "Day 3 of 7 · first charge 30 Dec"), copy.strip)
        assertEquals(MembershipAction.CancelTrial, copy.other)
    }

    @Test
    fun `a failed payment, a pause and an end`() {
        val late = membership(MembershipViewState.PastDue).copy(payment = PaymentState("2026-12-23T10:00:00Z", nextRetryAt = "2026-12-26T10:00:00Z"))
        assertEquals("Your payment on 23 Dec didn’t go through. We will retry on 26 Dec. You keep your membership until 12 Jan.", copy(late).problem)
        val inPlay = copy(late.copy(managedBy = MembershipManager.GooglePlay))
        assertEquals("Your payment on 23 Dec didn’t go through. Update your payment method in Google Play.", inPlay.problem)

        val pause = MembershipPause("scheduled", "2027-01-12T00:00:00Z", "2027-02-12T00:00:00Z")
        val scheduled = copy(membership(MembershipViewState.Paused).copy(pause = pause))
        assertEquals("Pause starts 12 Jan · resumes 12 Feb", scheduled.line)
        assertEquals(MembershipAction.CancelPause, scheduled.main)
        val running = copy(membership(MembershipViewState.Paused).copy(pause = pause.copy(phase = "active")))
        assertEquals("No charge in January. Everything resumes on 12 Feb. Your games and Mistake Bank stay as they are.", running.note)
        assertEquals(MembershipAction.ResumeNow, running.main)

        assertEquals("Ending now", copy(membership(MembershipViewState.Cancelling).copy(periodEnd = "2026-12-24T00:00:00Z")).line)
        val admin = copy(membership(MembershipViewState.Free).copy(notes = listOf("admin_no_membership")))
        assertTrue(admin.isMember && admin.main == null)
    }

    @Test
    fun `the steps of leaving`() {
        assertEquals("Step 1 of 2" to "Before You Cancel", Leaving(membership(MembershipViewState.Active)).let { it.step to it.title })
        assertEquals("Cancel Your Trial?", Leaving(membership(MembershipViewState.Trial)).title)
        val short = Leaving(membership(MembershipViewState.Active).copy(actions = MembershipActions(cancel = true)))
        assertEquals("Step 1 of 1" to "Cancel Membership", short.step to short.title)
    }

    @Test
    fun `the banner of a failed payment`() {
        val issue = PaymentIssue(PaymentIssueState.Banner, "2026-12-27T00:00:00Z", "Dec 27")
        val web = Entitlement()
        val play = Entitlement(managedBy = "google_play")
        assertEquals("Your last payment failed. You keep access until 27 Dec.", PaymentWords.text(web, issue, ZoneOffset.UTC))
        assertEquals("Google Play couldn’t take your last payment. You keep access until 27 Dec.", PaymentWords.text(play, issue, ZoneOffset.UTC))
        val over = issue.copy(state = PaymentIssueState.Expired)
        assertTrue(PaymentWords.renews(web, over, isOpen = true))
        assertFalse(PaymentWords.renews(web, over, isOpen = false) || PaymentWords.renews(play, over, true) || PaymentWords.renews(web, issue, true))
    }

    @Test
    fun `who has finished the set-up without knowing it`() {
        val me = MeData(MeUser("anna"), Entitlement(entitled = true), onboarding = OnboardingView("plan"))
        val declined = DevicePreferences(planDeclinedBy = listOf("anna"))
        assertTrue(SetupFinisher.isFinished(me, declined))
        assertFalse(SetupFinisher.isFinished(me, DevicePreferences()))
        assertFalse(SetupFinisher.isFinished(me.copy(entitlement = Entitlement()), declined))
        assertFalse(SetupFinisher.isFinished(me.copy(onboarding = OnboardingView("done", done = true)), declined))
    }

    /** What Google Play Billing gets from the Play Store app. */
    private fun details(json: String): ProductDetails =
        ProductDetails::class.java.getDeclaredConstructor(String::class.java).apply { isAccessible = true }.newInstance(json)

    private fun phase(price: String, micros: Long, period: String, mode: Int) =
        """{"formattedPrice":"$price","priceAmountMicros":$micros,"priceCurrencyCode":"USD","billingPeriod":"$period","recurrenceMode":$mode,"billingCycleCount":${if (mode == 1) 0 else 1}}"""

    @Test
    fun `the plans of Google Play`() {
        val monthly = phase("$5.00", 5_000_000, "P1M", 1)
        val yearly = phase("$50.00", 50_000_000, "P1Y", 1)
        val free = phase("Free", 0, "P1W", 2)
        fun offer(plan: String, id: String?, token: String, phases: String) =
            """{"basePlanId":"$plan",${id?.let { "\"offerId\":\"$it\"," }.orEmpty()}"offerIdToken":"$token","pricingPhases":[$phases],"offerTags":[]}"""
        fun coaching(vararg offers: String) = details(
            """{"productId":"coaching","type":"subs","title":"Coaching","name":"Coaching","subscriptionOfferDetails":[${offers.joinToString()}]}""",
        )
        val base = listOf(offer("monthly", null, "m", monthly), offer("yearly", null, "y", yearly))
        val trials = coaching(offer("monthly", "trial-monthly", "mt", "$free,$monthly"), offer("yearly", "trial-yearly", "yt", "$free,$yearly"), *base.toTypedArray())
        val month = trials.toStoreProduct(StorePlan.Monthly, Locale.US)
        assertEquals("$5.00" to 7, month?.price to month?.trialDays)
        val year = trials.toStoreProduct(StorePlan.Yearly, Locale.US)
        assertEquals(Triple("$50.00", "$4.17", 7), Triple(year?.price, year?.monthlyPrice, year?.trialDays))
        assertEquals("yt", trials.offerToken(StorePlan.Yearly, withTrial = true))
        assertEquals("y", trials.offerToken(StorePlan.Yearly, withTrial = false))

        // Somebody who had a trial: Google Play leaves those offers out.
        val used = coaching(*base.toTypedArray())
        assertNull(used.toStoreProduct(StorePlan.Monthly, Locale.US)?.trialDays)
        assertEquals("m", used.offerToken(StorePlan.Monthly, withTrial = true))
        assertNull(coaching(base[0]).toStoreProduct(StorePlan.Yearly, Locale.US))

        val lifetime = details(
            """{"productId":"coaching_lifetime","type":"inapp","title":"Lifetime","name":"Lifetime","oneTimePurchaseOfferDetails":{"formattedPrice":"$200.00","priceAmountMicros":200000000,"priceCurrencyCode":"USD"}}""",
        )
        assertEquals("$200.00", lifetime.toStoreProduct(StorePlan.Lifetime, Locale.US)?.price)
        assertNull(lifetime.offerToken(StorePlan.Lifetime, withTrial = true))
    }
}
