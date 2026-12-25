package tech.playchess.replaychess.shell

import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.shell.panel.NotificationRules
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NotificationRulesTest {
    private val now = Instant.parse("2026-12-24T18:30:00Z")
    private val fresh = DevicePreferences()

    private fun allows(entry: NotificationEntry, allowance: PushAllowance = PushAllowance.Unasked, device: DevicePreferences = fresh, days: Long = 0) =
        NotificationRules.allows(entry, allowance, device, now.toEpochMilli() + days * 24 * 60 * 60 * 1_000)

    @Test
    fun `the app asks by itself once, and after Not Now not for thirty days`() {
        for (entry in listOf(NotificationEntry.ReviewComplete, NotificationEntry.BankAdd)) {
            assertTrue(allows(entry))
            assertTrue(NotificationRules.comesOnce(entry))
            assertFalse(allows(entry, device = fresh.copy(notificationPromptShown = true)))
            assertFalse(allows(entry, PushAllowance.Allowed))
            assertFalse(allows(entry, PushAllowance.Blocked))
            val later = NotificationRules.afterNotNow(fresh, now.toEpochMilli())
            assertFalse(allows(entry, device = later, days = 29))
            assertTrue(allows(entry, device = later, days = 30))
        }
    }

    @Test
    fun `somebody who waits for a friend is asked while the system has not asked`() {
        val seen = fresh.copy(notificationPromptShown = true)
        assertTrue(allows(NotificationEntry.Challenge, device = seen))
        assertFalse(allows(NotificationEntry.Challenge, PushAllowance.Blocked))
        assertTrue(allows(NotificationEntry.Settings, PushAllowance.Blocked, seen))
    }

    @Test
    fun `the confirmation says when the next reminder comes`() {
        fun text(next: String?, zone: ZoneId = ZoneOffset.UTC) = NotificationRules.confirmation(next, now, zone)
        assertEquals("Reminders are on. Next one today at 19:00.", text("2026-12-24T19:00:00.000Z"))
        assertEquals("Reminders are on. Next one tomorrow at 07:00.", text("2026-12-25T07:00:00.000Z"))
        // In India it is midnight already.
        assertEquals("Reminders are on. Next one today at 19:00.", text("2026-12-25T13:30:00.000Z", ZoneId.of("Asia/Kolkata")))
        assertEquals("Push is on for this device.", text(null))
        assertEquals("Push is on for this device.", text("soon"))
    }
}
