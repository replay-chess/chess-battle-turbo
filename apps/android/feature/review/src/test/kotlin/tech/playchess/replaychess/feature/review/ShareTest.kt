package tech.playchess.replaychess.feature.review

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.CompleteMoment
import tech.playchess.replaychess.core.data.model.MomentResult
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.ReviewComplete
import tech.playchess.replaychess.core.data.model.ShareLink
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.feature.review.complete.CompleteModel
import tech.playchess.replaychess.feature.review.complete.CompleteText
import tech.playchess.replaychess.feature.review.complete.CompleteText.Primary
import tech.playchess.replaychess.feature.review.share.ShareReviewModel
import tech.playchess.replaychess.feature.review.share.ShareReviewModel.Link
import tech.playchess.replaychess.feature.review.share.ShareText
import tech.playchess.replaychess.feature.review.share.SharedReviewModel
import java.time.ZoneOffset
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV5, RV6 and RV7: the end of a review, its public link, and a review that somebody shared. */
@OptIn(ExperimentalCoroutinesApi::class)
class ShareTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private val analytics = FakeAnalytics()
    private val config = AppConfig(
        siteOrigin = "https://dev.example.test",
        socketOrigin = "",
        clerkPublishableKey = "",
        environment = "dev",
        versionName = "1",
        versionCode = 1,
        storePurchases = false,
    )

    private fun share(ref: String = DONE) = ShareReviewModel(ref, api, analytics, config)

    @Test
    fun `nothing is public before the link is made`() = runTest {
        val model = share()
        advanceUntilIdle()
        assertEquals(ShareReviewModel.Phase.Ready, model.phase)
        assertEquals(Link.None, model.link)
        assertNull(model.imageAddress)
        assertEquals("knightowl_88 vs Opponent (1220)", model.preview?.title)
        model.showUsername(false)
        assertEquals("A Replay Chess player vs Opponent (1220)", model.preview?.title)
        assertEquals(0, api.count("POST"))
        // The moment that cost the most.
        assertEquals("Key moment: 19.Qd2, marked Miss. The arrow shows Rxf5.", model.preview?.boardLabel)
    }

    @Test
    fun `a lost answer is asked for with the same key`() = runTest {
        val model = share()
        advanceUntilIdle()
        api.problems["/share"] = FakeApi.OFFLINE
        model.create()
        assertEquals(Link.Creating, model.link)
        advanceUntilIdle()
        assertEquals(Link.Failed("You’re offline. Try again when you’re back."), model.link)
        api.problems.clear()
        model.create()
        advanceUntilIdle()
        val keys = api.sent.filter { "/share" in it.path }.map { it.idempotencyKey }
        assertEquals(2, keys.size)
        assertEquals(1, keys.toSet().size)
        assertNotNull(model.live)
        assertEquals(listOf("review_shared"), analytics.names)
    }

    @Test
    fun `the name can be hidden and the link turned off`() = runTest {
        val model = share()
        advanceUntilIdle()
        model.create()
        advanceUntilIdle()
        api.problem = FakeApi.BROKEN
        model.showUsername(false)
        assertFalse(model.showsUsername)
        advanceUntilIdle()
        assertTrue(model.showsUsername)
        assertEquals("Couldn’t update the link. Try again.", model.problem)
        model.stop()
        advanceUntilIdle()
        assertEquals("Couldn’t turn the link off. Try again.", model.problem)
        assertNotNull(model.live)
        // Somebody turned it off already.
        api.problem = FakeApi.GONE
        model.stop()
        advanceUntilIdle()
        assertEquals(Link.Revoked, model.link)
    }

    @Test
    fun `the picture comes only from our own server`() = runTest {
        val model = share()
        advanceUntilIdle()
        api.answers["/share"] = { _, data -> data.with("imageUrl" to JsonPrimitive("https://elsewhere.test/r/xyz2qr72/card.png?v=1")) }
        model.create()
        advanceUntilIdle()
        assertEquals("https://dev.example.test/r/xyz2qr72/card.png?v=1", model.imageAddress)
        api.answers["/share"] = { _, data -> data.with("imageUrl" to JsonPrimitive("https://elsewhere.test/other")) }
        model.create()
        advanceUntilIdle()
        assertNull(model.imageAddress)
    }

    @Test
    fun `a review that is not finished cannot be shared`() = runTest {
        val running = share("cmxf814kvxykm9wdry95a7m5q")
        advanceUntilIdle()
        assertEquals(ShareReviewModel.Phase.NotDone, running.phase)
        api.problem = FakeApi.NO_MEMBER
        assertIs<ShareReviewModel.Phase.Locked>(share().also { advanceUntilIdle() }.phase)
        api.problem = FakeApi.NOT_FOUND
        assertEquals(ShareReviewModel.Phase.Missing, share().also { advanceUntilIdle() }.phase)
        api.problem = FakeApi.OFFLINE
        val model = share().also { advanceUntilIdle() }
        assertIs<ShareReviewModel.Phase.Failed>(model.phase)
        api.problem = null
        model.retry()
        advanceUntilIdle()
        assertEquals(ShareReviewModel.Phase.Ready, model.phase)
    }

    @Test
    fun `the words of a link`() {
        assertEquals("You’ve made a lot of links today. Try again in 2 h.", ShareText.failed(ApiError(ApiErrorCode.RATE_LIMITED, retryAfterSeconds = 3601)))
        assertEquals("You’ve made a lot of links today. Try again later.", ShareText.failed(ApiError(ApiErrorCode.RATE_LIMITED)))
        assertEquals("Couldn’t create the link. Try again.", ShareText.failed(FakeApi.BROKEN))
        val link = ShareLink("abc", "https://replaychess.example.com/r/abc", expiresAt = "2027-01-22T18:30:00.000Z")
        assertEquals("Link works until Jan 22", ShareText.expiry(link, ZoneOffset.UTC))
        assertEquals("replaychess.example.com/r/abc", ShareText.shown(link.url))
    }

    // A shared review

    @Test
    fun `a shared review opens at its moment`() = runTest {
        val model = SharedReviewModel("xyz2qr72", api, FakeSenses())
        advanceUntilIdle()
        val ready = assertIs<SharedReviewModel.Phase.Ready>(model.phase)
        assertEquals(ready.review.moment?.ply ?: (ready.line.size - 1), model.ply)
        model.show(0)
        assertEquals(0, model.ply)
        api.problem = FakeApi.GONE
        model.load()
        advanceUntilIdle()
        assertEquals(SharedReviewModel.Phase.Gone, model.phase)
        api.problem = FakeApi.NOT_FOUND
        model.load()
        advanceUntilIdle()
        assertEquals(SharedReviewModel.Phase.Missing, model.phase)
        assertEquals(33, SharedReviewModel.startPly("r3r1k1/8/8/8/8/8/8/3R1K1R b - - 3 17"))
    }

    // Review complete

    private val page: ReviewComplete =
        RcJson.decodeFromJsonElement(ReviewComplete.serializer(), Fixtures().answer("GET", "/api/review/$DONE/complete").second.getValue("data"))

    private fun ReviewComplete.answered(count: Int): ReviewComplete =
        copy(moments = moments.mapIndexed { index, it -> it.copy(result = if (index < count) MomentResult.Found else null) }, reviewed = count, partial = count < moments.size)

    @Test
    fun `the end of a review counts what was done`() {
        val open = CompleteText.of(page.answered(1))
        assertEquals("1 of 3 moments reviewed · 3 added to your Mistake Bank. The first one comes back tomorrow.", open.lead)
        assertEquals(CompleteText.Open(1, 2), open.open)
        assertEquals("Finish the Last 2 Moments", CompleteText.finishRow(2))
        assertEquals("Finish the Last Moment", CompleteText.finishRow(1))
        assertEquals("Drill These 3 Mistakes · ~2 min", open.primary.label)

        val done = CompleteText.of(page.answered(3))
        assertEquals("Review complete" to CompleteText.State.Done, done.title to done.state)
        assertNull(done.open)
        assertEquals("Drill This Mistake · ~1 min", CompleteText.of(page.answered(3).copy(added = 1)).primary.label)
        assertEquals(Primary.Home, CompleteText.of(page.answered(3).copy(added = 0)).primary)
        val withoutBank = CompleteText.of(page.answered(3).copy(added = null, found = 2))
        assertEquals(Primary.PlayAgain, withoutBank.primary)
        assertEquals("3 moments reviewed.", withoutBank.lead)
        assertEquals(listOf("Accuracy", "Moments", "Found"), withoutBank.tiles.map { it.label })
    }

    @Test
    fun `a clean game and one without turning points`() {
        val clean = CompleteText.of(page.copy(isClean = true, moments = emptyList(), added = 0, bestThisMonth = true))
        assertEquals("Clean game", clean.title)
        assertEquals("Accuracy 77 is your best this month.", clean.footnote)
        val quiet = CompleteText.of(page.copy(moments = emptyList(), added = 0))
        assertEquals("No turning points in this game.", quiet.title)
        assertEquals(Primary.PlayAgain, quiet.primary)
        val moment: CompleteMoment = page.moments.last()
        assertEquals("You played 21.Bxc6 · best was Ne2", CompleteText.played(moment))
        assertEquals("Blunder · not reviewed yet", CompleteText.result(moment))
        assertEquals("Blunder · you saw the answer", CompleteText.result(moment.copy(result = MomentResult.Revealed)))
    }

    @Test
    fun `the page after a review loads, waits for the analysis and fails`() = runTest {
        fun model() = CompleteModel(DONE, api, FakeSession.of())
        val model = model()
        model.load()
        advanceUntilIdle()
        assertIs<CompleteModel.Phase.Ready>(model.phase)
        assertTrue(model.hasCoach && model.canShare)
        // Coming back asks again; without a network the page stays.
        api.problem = FakeApi.OFFLINE
        model.load()
        advanceUntilIdle()
        assertIs<CompleteModel.Phase.Ready>(model.phase)
        for ((problem, phase) in listOf(FakeApi.CONFLICT to CompleteModel.Phase.NotDone, FakeApi.NOT_FOUND to CompleteModel.Phase.Missing)) {
            api.problem = problem
            assertEquals(phase, model().also { it.load() }.also { advanceUntilIdle() }.phase)
        }
        api.problem = FakeApi.NO_MEMBER
        assertIs<CompleteModel.Phase.Locked>(model().also { it.load() }.also { advanceUntilIdle() }.phase)
    }

    private companion object {
        const val DONE = "cmuiis3aktoq8d299j90i4r67"
    }
}
