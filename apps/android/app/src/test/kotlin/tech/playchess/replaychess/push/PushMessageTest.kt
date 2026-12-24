package tech.playchess.replaychess.push

import tech.playchess.replaychess.core.data.push.PushChannel
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteParser
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class PushMessageTest {
    /** The `data` block of `apps/analysis-worker/src/notify/fcm.ts`. */
    private val data = mapOf(
        "v" to "1",
        "id" to "ntf_1",
        "kind" to "REVIEW_READY",
        "url" to "/review/8kq2xh4m",
        "sig" to "abc",
        "title" to "Your review is ready",
        "body" to "You vs Carlsen, 1953",
        "tag" to "review-8kq2xh4m",
    )

    @Test
    fun `reads a message of the server`() = assertEquals(
        PushMessage(
            id = "ntf_1",
            kind = "REVIEW_READY",
            url = "/review/8kq2xh4m",
            signature = "abc",
            title = "Your review is ready",
            body = "You vs Carlsen, 1953",
            tag = "review-8kq2xh4m",
        ),
        PushMessage.parse(data),
    )

    @Test
    fun `the kind is the tag when there is none`() = assertEquals("review_ready", PushMessage.parse(data - "tag")?.tag)

    @Test
    fun `a message it cannot show is dropped`() {
        for (key in listOf("v", "id", "kind", "title")) assertNull(PushMessage.parse(data - key), key)
        assertNull(PushMessage.parse(data + ("v" to "2")))
        assertNull(PushMessage.parse(emptyMap()))
    }

    @Test
    fun `every kind has its channel, a new kind has one too`() {
        val channels = mapOf(
            "CHALLENGE" to PushChannel.Challenge,
            "TOURNAMENT_STARTING" to PushChannel.TournamentStart,
            "TOURNAMENT_NEW" to PushChannel.TournamentStart,
            "REVIEW_READY" to PushChannel.ReviewReady,
            "MISTAKES_DUE" to PushChannel.MistakesDue,
            "WEEKLY_PROGRESS" to PushChannel.WeeklyProgress,
            "TRIAL_ENDING" to PushChannel.Account,
            "PAYMENT_FAILED" to PushChannel.Account,
            "TEST" to PushChannel.Account,
            "SOMETHING_NEW" to PushChannel.Account,
        )
        for ((kind, channel) in channels) assertEquals(channel, PushChannel.ofKind(kind), kind)
        assertEquals(PushChannel.entries.size, PushChannel.entries.map { it.id }.toSet().size)
    }

    @Test
    fun `no banner over a game or for the screen that is open`() {
        val links = RouteParser("https://site.test")
        val push = checkNotNull(PushMessage.parse(data)).copy(url = "/train/bank?view=due")
        fun hidden(open: AppRoute?) = PushService.isInTheWay(push, open, links)
        assertEquals(false, hidden(null))
        assertEquals(false, hidden(AppRoute.Home))
        assertEquals(true, hidden(AppRoute.Game("cmdh0abcdefghijklmnopqrst")))
        assertEquals(true, hidden(links.route("/train/bank?view=due")))
    }
}
