package tech.playchess.replaychess.shell

import org.junit.Test
import tech.playchess.replaychess.core.data.model.NoticeArea
import tech.playchess.replaychess.core.data.model.NoticeMode
import tech.playchess.replaychess.core.data.model.SystemNotice
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.assertEquals
import kotlin.test.assertNull

class NoticesTest {
    private val india = ZoneId.of("Asia/Kolkata")
    private val notice = SystemNotice(
        id = "n1",
        mode = NoticeMode.Scheduled,
        startsAt = "2026-11-20T14:00:00.000Z",
        endsAt = "2026-11-20T15:00:00.000Z",
        affects = listOf(NoticeArea.All),
    )

    private fun text(notice: SystemNotice, now: String, zone: ZoneId = india) = notice.banner(Instant.parse(now), zone)?.text

    @Test
    fun `a planned one is told for a day before it starts`() {
        assertNull(text(notice, "2026-11-19T13:59:00Z"))
        assertEquals(
            "Scheduled maintenance tomorrow at 14:00 UTC (19:30 your time). Games in progress will resume.",
            text(notice, "2026-11-19T14:00:00Z"),
        )
        assertEquals(
            "Scheduled maintenance today at 14:00 UTC. Games in progress will resume.",
            text(notice, "2026-11-20T13:00:00Z", ZoneOffset.UTC),
        )
        // The start is a plan: the server says when it is active.
        assertEquals("n1:scheduled", notice.banner(Instant.parse("2026-11-20T14:59:00Z"), india)?.key)
        assertNull(text(notice, "2026-11-20T15:00:00Z"))
    }

    @Test
    fun `a running one names what is paused`() {
        val active = notice.copy(mode = NoticeMode.Active)
        val now = "2026-11-20T14:10:00Z"
        assertEquals("ReplayChess is getting an upgrade. Back around 15:00 UTC (20:30 your time).", text(active, now))
        fun of(vararg areas: NoticeArea) = text(active.copy(affects = areas.toList()), now, ZoneOffset.UTC)
        assertEquals("Online play is paused for maintenance. Back around 15:00 UTC.", of(NoticeArea.Online))
        assertEquals("Game imports are paused for maintenance. Back around 15:00 UTC.", of(NoticeArea.Import))
        assertEquals(
            "Online play, the coach and game imports are paused for maintenance. Back around 15:00 UTC.",
            of(NoticeArea.Online, NoticeArea.Coach, NoticeArea.Import),
        )
        assertNull(of(NoticeArea.Unknown))
    }

    @Test
    fun `the end is told for ten minutes, and closing one kind leaves the next`() {
        val over = notice.copy(mode = NoticeMode.Resolved)
        assertEquals("Maintenance is over. Everything is back.", text(over, "2026-11-20T15:09:59Z"))
        assertNull(text(over, "2026-11-20T15:10:00Z"))
        assertEquals("n1:resolved", over.banner(Instant.parse("2026-11-20T15:00:00Z"), india)?.key)
        assertNull(text(over.copy(endsAt = "soon"), "2026-11-20T15:00:00Z"))
    }

    @Test
    fun `the share of the planned time`() {
        assertEquals(0f, notice.share(Instant.parse("2026-11-20T13:00:00Z")))
        assertEquals(0.25f, notice.share(Instant.parse("2026-11-20T14:15:00Z")))
        assertEquals(1f, notice.share(Instant.parse("2026-11-20T16:00:00Z")))
        assertEquals(0f, notice.copy(endsAt = notice.startsAt).share(Instant.parse("2026-11-20T14:15:00Z")))
    }

    @Test
    fun `only a safe address of a status page`() {
        assertEquals("https://status.example", notice.copy(statusUrl = "https://status.example").statusPage)
        assertNull(notice.copy(statusUrl = "javascript:alert(1)").statusPage)
        assertNull(notice.statusPage)
    }

    @Test
    fun `the countdown`() {
        assertEquals("09:05", countdownText(Duration.ofSeconds(545)))
        assertEquals("1:00:01", countdownText(Duration.ofSeconds(3601)))
        assertEquals("00:00", countdownText(Duration.ofSeconds(-4)))
    }
}
