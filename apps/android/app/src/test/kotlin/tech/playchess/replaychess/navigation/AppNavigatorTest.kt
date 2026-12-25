package tech.playchess.replaychess.navigation

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.LinkTarget
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.RouteParser
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AppNavigatorTest {
    private val links = RouteParser("https://www.playchess.tech")
    private val navigator = AppNavigator(links)

    private fun routes(of: AppNavigator = navigator) = of.visibleStack.map { it.route }

    private fun signedOut(link: String? = null) = AppNavigator(links).apply {
        link?.let(::openFromOutside)
        moveGate(Gate.SignedOut)
    }

    @Test
    fun `starts on Home with the first screen of every tab`() {
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes())
        assertEquals(AppTab.entries.map { it.root }, navigator.allEntries.map { it.route })
    }

    @Test
    fun `every tab keeps its own stack`() {
        navigator.switchTab(AppTab.Train)
        navigator.push(AppRoute.WeaknessProfile())
        navigator.switchTab(AppTab.Learn)
        assertEquals(AppTab.Learn.root, navigator.current.route)
        navigator.switchTab(AppTab.Train)
        assertEquals(AppRoute.WeaknessProfile(), navigator.current.route)
    }

    @Test
    fun `a tap on the current tab goes back to its first screen`() {
        navigator.switchTab(AppTab.Train)
        navigator.push(AppRoute.MistakeBank())
        navigator.push(AppRoute.WeaknessProfile())
        navigator.switchTab(AppTab.Train)
        assertEquals(AppRoute.Train, navigator.current.route)
    }

    @Test
    fun `a first screen that is asked for again is told so`() {
        val learn = AppTab.Learn
        navigator.switchTab(learn)
        navigator.push(AppRoute.Legend("mikhail-tal"))
        assertEquals(0, navigator.timesReopened(learn))
        val first = navigator.allEntries.first { it.route == learn.root }
        navigator.push(learn.root)
        assertEquals(first, navigator.current)
        assertEquals(1, navigator.timesReopened(learn))
        assertEquals(0, navigator.timesReopened(AppTab.Train))
    }

    @Test
    fun `back leaves the stack, then the tab, and Home is last`() {
        navigator.switchTab(AppTab.Train)
        navigator.push(AppRoute.MistakeBank())
        assertEquals(listOf(AppRoute.Home, AppRoute.Train, AppRoute.MistakeBank()), routes())
        navigator.pop()
        assertEquals(listOf<AppRoute>(AppRoute.Home, AppRoute.Train), routes())
        navigator.pop()
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes())
        assertEquals(AppTab.Home, navigator.tab)
        // With one screen left the system closes the app; the navigator does nothing.
        navigator.pop()
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes())
    }

    @Test
    fun `the first screen of a tab has no back button`() {
        navigator.switchTab(AppTab.Train)
        assertNull(navigator.below(navigator.current))
        navigator.push(AppRoute.MistakeBank())
        assertEquals(AppRoute.Train, navigator.below(navigator.current)?.route)
    }

    @Test
    fun `a double tap opens a screen once`() {
        navigator.push(AppRoute.Game("abc123"))
        navigator.push(AppRoute.Game("abc123"))
        assertEquals(2, navigator.visibleStack.size)
    }

    @Test
    fun `the same screen twice on a stack has two identities`() {
        navigator.push(AppRoute.Player("tal"))
        navigator.push(AppRoute.Game("g1"))
        navigator.push(AppRoute.Player("tal"))
        assertEquals(navigator.visibleStack.size, navigator.visibleStack.map { it.id }.toSet().size)
    }

    @Test
    fun `replace swaps the top screen and never the first one`() {
        navigator.push(AppRoute.Coach())
        navigator.replace(AppRoute.Game("g1"))
        assertEquals(listOf(AppRoute.Home, AppRoute.Game("g1")), routes())
        navigator.pop()
        navigator.replace(AppRoute.Game("g2"))
        assertEquals(listOf(AppRoute.Home, AppRoute.Game("g2")), routes())
    }

    @Test
    fun `replacing by the screen below goes back to it`() {
        navigator.push(AppRoute.Tournaments())
        val list = navigator.current
        navigator.push(AppRoute.TournamentJoin("friday"))
        navigator.replace(AppRoute.Tournaments())
        assertEquals(list, navigator.current)
        assertEquals(listOf(AppRoute.Home, AppRoute.Tournaments()), routes())
    }

    @Test
    fun `pushing the first screen of a tab selects the tab`() {
        navigator.push(AppRoute.MistakeBank())
        navigator.push(AppRoute.Train)
        assertEquals(AppTab.Train, navigator.tab)
        assertEquals(AppRoute.Train, navigator.current.route)
    }

    @Test
    fun `sheets do not go on a stack`() {
        navigator.present(AppRoute.AccountMenu)
        assertEquals(AppRoute.AccountMenu, navigator.sheet)
        assertEquals(1, navigator.visibleStack.size)
        navigator.push(AppRoute.Settings)
        assertNull(navigator.sheet)
        assertEquals(AppRoute.Settings, navigator.current.route)
    }

    @Test
    fun `the paywall remembers where it was opened`() {
        navigator.switchTab(AppTab.Train)
        navigator.showPaywall(PaywallReason.entries.first())
        val paywall = assertIs<AppRoute.Paywall>(navigator.current.route)
        assertEquals("/train", paywall.returnTo)
        assertTrue(navigator.current.presented)
    }

    @Test
    fun `a link from outside opens in its tab`() {
        navigator.push(AppRoute.Settings)
        navigator.openFromOutside("https://www.playchess.tech/train/bank")
        assertEquals(AppTab.Train, navigator.tab)
        assertEquals(listOf(AppRoute.Home, AppRoute.Settings, AppRoute.Train, AppRoute.MistakeBank()), routes())
    }

    @Test
    fun `a link that makes no sense opens Home, another site is not opened`() = runTest {
        navigator.openFromOutside("https://evil.example/train")
        assertEquals(AppRoute.Home, navigator.current.route)
        navigator.openFromOutside("javascript:alert(1)")
        assertEquals(AppRoute.Home, navigator.current.route)
        assertNull(navigator.below(navigator.current))
        navigator.openFromOutside("https://www.playchess.tech/blog")
        assertIs<LinkTarget.SitePage>(navigator.outsideLinks.first())
        assertEquals(AppRoute.Home, navigator.current.route)
    }

    @Test
    fun `a dead link says so, from the web and with our own scheme`() {
        navigator.openFromOutside("https://www.playchess.tech/train/nothing/here")
        assertIs<AppRoute.NotFound>(navigator.current.route)
        navigator.openFromOutside("replaychess://nowhere")
        assertEquals(AppRoute.NotFound("nowhere"), navigator.current.route)
        // It is not worth a second look after the app was closed.
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes(AppNavigator(links, navigator.save())))
    }

    @Test
    fun `a push message of a newer server opens Home`() {
        navigator.openFromPush("/train/bank?view=due")
        assertEquals(AppTab.Train, navigator.tab)
        for (link in listOf("/train/nothing/here", "/blog", "", "https://evil.example/train")) {
            navigator.openFromPush(link)
            assertEquals(AppRoute.Home, navigator.current.route, link)
        }
    }

    @Test
    fun `a tap on the tab whose first screen is open is counted`() {
        navigator.switchTab(AppTab.Train)
        assertEquals(0, navigator.reselects(AppTab.Train))
        navigator.push(AppRoute.MistakeBank())
        navigator.switchTab(AppTab.Train)
        assertEquals(0, navigator.reselects(AppTab.Train))
        navigator.switchTab(AppTab.Train)
        assertEquals(1, navigator.reselects(AppTab.Train))
        assertEquals(0, navigator.reselects(AppTab.Home))
    }

    @Test
    fun `the same person comes back to the same place after a session that ended by itself`() {
        fun ended() = AppNavigator(links).apply {
            moveGate(Gate.Open, "ann")
            switchTab(AppTab.Train)
            push(AppRoute.MistakeBank())
            keepPlace("ann")
            moveGate(Gate.SignedOut)
        }
        val same = AppNavigator(links, ended().save())
        assertEquals(AppRoute.MistakeBank(), same.placeRoute)
        assertEquals(AppRoute.MistakeBank(), same.routeAfterSignIn)
        same.moveGate(Gate.Open, "ann")
        assertEquals(listOf(AppRoute.Home, AppRoute.Train, AppRoute.MistakeBank()), routes(same))
        assertNull(same.placeRoute)

        val other = ended()
        other.moveGate(Gate.Open, "ben")
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes(other))
        val chosen = ended().apply { forgetPlace() }
        chosen.moveGate(Gate.Open, "ann")
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes(chosen))
    }

    @Test
    fun `a screen can only suggest the question about notifications`() = runTest {
        navigator.moveGate(Gate.Open)
        val question = AppRoute.NotificationPrompt(NotificationEntry.ReviewComplete)
        navigator.present(question)
        assertNull(navigator.sheet)
        assertEquals(question, navigator.questions.first())
        navigator.present(AppRoute.AccountMenu)
        assertFalse(navigator.ask(question))
        navigator.closeSheet()
        assertTrue(navigator.ask(question))
        assertEquals(question, navigator.sheet)
        navigator.push(AppRoute.Game("g1"))
        assertFalse(navigator.ask(question))
        // In the settings the person has asked for it.
        navigator.pop()
        navigator.present(AppRoute.NotificationPrompt(NotificationEntry.Settings))
        assertIs<AppRoute.NotificationPrompt>(navigator.sheet)
    }

    @Test
    fun `a search for an opponent does not start again after the end of the process`() {
        navigator.moveGate(Gate.Open)
        navigator.switchTab(AppTab.Play)
        navigator.push(AppRoute.Queue(ClockPreset.entries.first()))
        val back = AppNavigator(links, navigator.save())
        assertEquals(AppTab.Play, back.tab)
        assertEquals(AppTab.Play.root, back.current.route)
    }

    @Test
    fun `links inside the app`() = runTest {
        assertTrue(navigator.open("/train/bank"))
        assertEquals(AppRoute.MistakeBank(), navigator.current.route)
        assertTrue(navigator.open("https://lichess.org/abc"))
        assertEquals(LinkTarget.External("https://lichess.org/abc"), navigator.outsideLinks.first())
        assertFalse(navigator.open("intent://x"))
    }

    @Test
    fun `signed out shows sign-in and the public screens`() {
        val navigator = signedOut()
        assertIs<AppRoute.SignIn>(navigator.current.route)
        navigator.push(AppRoute.Tournaments())
        assertEquals(AppRoute.Tournaments(), navigator.current.route)
        navigator.push(AppRoute.Train)
        assertEquals(AppRoute.SignIn("/train"), navigator.current.route)
        navigator.moveGate(Gate.Open)
        assertEquals(AppTab.Train, navigator.tab)
    }

    @Test
    fun `a link that starts the app survives the sign-in`() {
        val navigator = signedOut("/train/bank")
        assertIs<AppRoute.SignIn>(navigator.current.route)
        navigator.moveGate(Gate.Onboarding)
        assertIs<AppRoute.Onboarding>(navigator.current.route)
        navigator.push(AppRoute.Train)
        assertIs<AppRoute.Onboarding>(navigator.current.route)
        navigator.moveGate(Gate.Open)
        assertEquals(AppTab.Train, navigator.tab)
    }

    @Test
    fun `a public link that starts the app opens without an account`() {
        val navigator = signedOut("/tournaments")
        assertEquals(AppRoute.Tournaments(), navigator.current.route)
        assertIs<AppRoute.SignIn>(navigator.below(navigator.current)?.route)
    }

    @Test
    fun `signing out closes everything of the account`() {
        navigator.moveGate(Gate.Open)
        navigator.switchTab(AppTab.Review)
        navigator.push(AppRoute.Review("g1"))
        navigator.moveGate(Gate.SignedOut)
        assertEquals(1, navigator.visibleStack.size)
        navigator.moveGate(Gate.Open)
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes())
        assertEquals(AppTab.entries.size, navigator.allEntries.size)
    }

    @Test
    fun `stacks survive the end of the process`() {
        navigator.moveGate(Gate.Open)
        navigator.switchTab(AppTab.Train)
        navigator.push(AppRoute.MistakeBank())
        navigator.switchTab(AppTab.Learn)
        val back = AppNavigator(links, navigator.save())
        assertEquals(AppTab.Learn, back.tab)
        assertEquals(navigator.allEntries, back.allEntries)
        back.push(AppRoute.Settings)
        assertNotEquals(back.current.id, navigator.allEntries.maxOf { it.id })
    }

    @Test
    fun `a saved state of another version starts fresh`() {
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes(AppNavigator(links, """{"tab":"Nowhere"}""")))
        assertEquals(listOf<AppRoute>(AppRoute.Home), routes(AppNavigator(links, "")))
    }
}
