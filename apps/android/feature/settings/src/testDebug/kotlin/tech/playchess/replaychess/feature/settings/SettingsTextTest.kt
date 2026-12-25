package tech.playchess.replaychess.feature.settings

import tech.playchess.replaychess.core.data.model.ChannelChoice
import tech.playchess.replaychess.core.data.model.DeletionCounts
import tech.playchess.replaychess.core.data.model.DeletionMembership
import tech.playchess.replaychess.core.data.model.DeletionPreview
import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.model.HelpAnswer
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.model.NotificationChannels
import tech.playchess.replaychess.core.data.model.NotificationPreferences
import tech.playchess.replaychess.core.data.model.SoundPreferences
import tech.playchess.replaychess.core.data.model.TrainPrefs
import tech.playchess.replaychess.core.data.model.TrainPrefsChange
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.feature.settings.account.DeleteAccount
import tech.playchess.replaychess.feature.settings.account.PasswordForm
import tech.playchess.replaychess.feature.settings.account.SecurityFailure
import tech.playchess.replaychess.feature.settings.connected.ChessComName
import tech.playchess.replaychess.feature.settings.list.SettingsSummary
import tech.playchess.replaychess.feature.settings.notifications.NotificationsState
import tech.playchess.replaychess.feature.settings.notifications.NotificationsViewModel
import tech.playchess.replaychess.feature.settings.notifications.PushState
import tech.playchess.replaychess.feature.settings.support.HelpSearch
import tech.playchess.replaychess.feature.settings.training.TimeZones
import tech.playchess.replaychess.feature.settings.training.TrainingViewModel
import tech.playchess.replaychess.feature.settings.ui.Words
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SettingsTextTest {
    private val winter = Instant.parse("2026-12-24T18:30:00Z")

    @Test
    fun `numbers, days and addresses`() {
        assertEquals("1 game", Words.count(1, "game"))
        assertEquals("1,234 games", Words.count(1234, "game"))
        assertEquals("1 December 2026", Words.date("2026-12-01"))
        assertEquals("soon", Words.day(null))
        assertEquals("24 Dec 2026", Words.dayOfYear("2026-12-24T18:30:00Z", ZoneOffset.UTC))
        assertEquals("", Words.dayOfYear("rubbish"))
        assertEquals("08:00", Words.hour(8))
        assertEquals("1:30", Words.clock(90))
        assertEquals("k••••@example.com", Words.masked("knightowl@example.com"))
        assertEquals("••••", Words.masked("nobody"))
    }

    @Test
    fun `the lines of the list`() {
        assertEquals("Muted", SettingsSummary.sounds(SoundPreferences(volume = 0)))
        assertEquals("Volume 60%", SettingsSummary.sounds(SoundPreferences(coachVoice = false)))
        assertEquals("10 a day · 5 new · 08:00", SettingsSummary.training(TrainPrefs("UTC", 4, 8, 10, 5)))
        val off = ChannelChoice()
        val none = NotificationChannels(off, off, ChannelChoice(push = true, email = true), off, off, off, off)
        // "New tournaments" is not on the page, so it cannot make this say "Push and email".
        assertEquals("Off", SettingsSummary.notifications(NotificationPreferences(none)))
        assertEquals("Email only", SettingsSummary.notifications(NotificationPreferences(none.copy(productNews = ChannelChoice(email = true)))))
        assertEquals("Email, password, your data", SettingsSummary.account(null))
    }

    @Test
    fun `time zones are cities with an offset`() {
        val zones = TimeZones.all(winter)
        assertEquals(zones.sortedBy { it.seconds }.map { it.seconds }, zones.map { it.seconds })
        val newYork = zones.first { it.id == "America/New_York" }
        assertEquals(TimeZones.Zone("America/New_York", "New York", "America", "UTC-05:00", -18_000), newYork)
        assertEquals("UTC+05:45", TimeZones.zone("Asia/Kathmandu", winter)?.offset)
        assertNull(TimeZones.zone("Mars/Olympus", winter))
        assertTrue(TimeZones.search("new y", zones).any { it.id == "America/New_York" })
        assertTrue(TimeZones.search("+05:30", zones).any { it.id == "Asia/Kolkata" })
        assertTrue(TimeZones.search("nowhere at all", zones).isEmpty())
        assertTrue(zones.none { it.region == "Etc" || it.region == "US" })
    }

    @Test
    fun `two names of one clock are the same, summer time counts`() {
        assertTrue(TimeZones.isSameClock("Asia/Calcutta", "Asia/Kolkata", winter))
        // The same in winter only.
        assertFalse(TimeZones.isSameClock("Europe/London", "Africa/Abidjan", winter))
        assertFalse(TimeZones.isSameClock("Europe/London", "Mars/Olympus", winter))
    }

    @Test
    fun `only what changed goes to the server`() {
        val plan = TrainPrefs("Europe/London", 4, 8, 10, 5, true)
        assertEquals(TrainPrefsChange(bankDailyCap = 20), TrainingViewModel.patch(plan, plan.copy(bankDailyCap = 20)))
        assertEquals(TrainPrefsChange(timeZone = "UTC", autoGrade = false), TrainingViewModel.patch(plan, plan.copy(timeZone = "UTC", autoGrade = false)))
        assertNull(TrainingViewModel.cooldown(1_000, 1_000))
        assertEquals("You can change this again in 1 minute.", TrainingViewModel.cooldown(31_000, 1_000))
        assertEquals("You can change this again in 10 minutes.", TrainingViewModel.cooldown(601_000, 1_000))
    }

    @Test
    fun `what push is doing`() {
        val allowed = NotificationsState(PushAllowance.Allowed)
        val device = DevicePreferences()
        assertEquals(PushState.On, NotificationsViewModel.pushOf(allowed, device, true))
        assertEquals(PushState.Off, NotificationsViewModel.pushOf(allowed, device.copy(pushOff = true), true))
        assertEquals(PushState.Failed, NotificationsViewModel.pushOf(allowed.copy(didFail = true), device.copy(pushOff = true), true))
        assertEquals(PushState.Off, NotificationsViewModel.pushOf(NotificationsState(PushAllowance.Unasked), device, true))
        assertEquals(PushState.Blocked, NotificationsViewModel.pushOf(NotificationsState(PushAllowance.Blocked), device, true))
        assertEquals(PushState.Missing, NotificationsViewModel.pushOf(allowed, device, false))
    }

    @Test
    fun `the question about the time zone`() {
        val now = winter.toEpochMilli()
        val device = DevicePreferences()
        assertEquals("Asia/Kolkata", NotificationsViewModel.askedZone("Europe/London", device, now, "Asia/Kolkata"))
        assertNull(NotificationsViewModel.askedZone("Asia/Calcutta", device, now, "Asia/Kolkata"))
        // Never set.
        assertNull(NotificationsViewModel.askedZone("UTC", device, now, "Asia/Kolkata"))
        assertNull(NotificationsViewModel.askedZone(null, device, now, "Asia/Kolkata"))
        assertNull(NotificationsViewModel.askedZone("Europe/London", device.copy(timeZonePromptSnoozedUntil = now + 1), now, "Asia/Kolkata"))
        assertEquals(listOf("07:15", "08:00", "13:00", "19:00", "21:30"), NotificationsViewModel.times("07:15"))
        assertEquals(4, NotificationsViewModel.times("19:00").size)
    }

    @Test
    fun `help is found by all words, questions first`() {
        val answers = listOf(
            HelpAnswer("a", topic = "x", q = "What does the coach do?", a = "It reads your games."),
            HelpAnswer("b", topic = "x", q = "How do I import games?", a = "Link an account."),
            HelpAnswer("c", topic = "x", q = "Zürich?", a = "A city."),
        )
        assertEquals(listOf("b", "a"), HelpSearch.find("games", answers).map { it.id })
        assertEquals(listOf("b"), HelpSearch.find(" GAMES import ", answers).map { it.id })
        assertEquals(listOf("c"), HelpSearch.find("zurich", answers).map { it.id })
        assertTrue(HelpSearch.find("refund", answers).isEmpty())
        assertEquals(answers, HelpSearch.find("  ", answers))
    }

    @Test
    fun `a membership of a store has to be cancelled there`() {
        val play = assertNotNull(DeleteAccount.membership(DeletionMembership(active = true, managedBy = MembershipManager.GooglePlay)))
        assertEquals("Your membership is billed by Google Play.", play.title)
        assertEquals(MembershipManager.GooglePlay, play.store)
        assertTrue(DeleteAccount.membership(DeletionMembership(active = true, managedBy = MembershipManager.AppStore))!!.title.endsWith("the App Store."))
        assertNull(DeleteAccount.membership(DeletionMembership(active = true, managedBy = MembershipManager.Web))!!.store)
        assertEquals("Your trial ends now", DeleteAccount.membership(DeletionMembership(inTrial = true, managedBy = MembershipManager.Web))!!.title)
        assertNull(DeleteAccount.membership(DeletionMembership()))
        val losses = DeleteAccount.losses(DeletionPreview(username = "a", counts = DeletionCounts(games = 1, mistakes = 1200)))
        assertEquals("1 game and their coach reviews", losses[0])
        assertTrue(losses[1].startsWith("1,200 positions"))
        listOf("in_game", "last_admin", "hosting_tournament", "something new").forEach { assertTrue(DeleteAccount.blocker(it).endsWith(".")) }
    }

    @Test
    fun `passwords and names are checked before the server sees them`() {
        assertEquals("Use at least 8 characters.", PasswordForm.check("short", "short")?.text)
        assertEquals("The two passwords don’t match.", PasswordForm.check("long enough", "long enougj")?.text)
        assertNull(PasswordForm.check("long enough", "long enough"))
        assertEquals(PasswordForm.Field.Current, PasswordForm.problem(SecurityFailure.WrongPassword).field)
        assertEquals(SecurityFailure.EmailTaken, SecurityFailure.of("form_identifier_exists"))
        assertEquals(SecurityFailure.Other, SecurityFailure.of(null))
        assertEquals("magnus", ChessComName.of(" https://www.chess.com/member/magnus?ref=1 ").lowercase())
        assertFalse(ChessComName.isValid("a b"))
    }
}
