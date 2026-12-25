package tech.playchess.replaychess.feature.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.model.BoardTheme
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.feature.settings.account.AccountSettings
import tech.playchess.replaychess.feature.settings.account.DeleteAccount
import tech.playchess.replaychess.feature.settings.account.DeleteSheet
import tech.playchess.replaychess.feature.settings.legal.LegalScreen
import tech.playchess.replaychess.feature.settings.legal.LegalViewModel
import tech.playchess.replaychess.feature.settings.list.SettingsScreen
import tech.playchess.replaychess.feature.settings.look.AppearanceSettings
import tech.playchess.replaychess.feature.settings.look.BoardSettings
import tech.playchess.replaychess.feature.settings.look.SoundPage
import tech.playchess.replaychess.feature.settings.notifications.NotificationSettings
import tech.playchess.replaychess.feature.settings.support.HelpScreen
import tech.playchess.replaychess.feature.settings.support.HelpViewModel
import tech.playchess.replaychess.feature.settings.training.TrainingSettings
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h2400dp-320dpi")
class SettingsScreenTest {
    @get:Rule
    val compose = createComposeRule()
    private var world = World()

    private fun show(scale: Float = 1f, content: @Composable () -> Unit) {
        compose.setContent { Stage(world, fontScale = scale, content = content) }
        compose.waitForIdle()
    }

    private fun tap(text: String) = compose.onNodeWithText(text).performScrollTo().performClick()

    @Test
    fun `every row of the list leads somewhere`() {
        show { SettingsScreen(world.list()) }
        val rows = listOf(
            "Board" to AppRoute.SettingsDetail(SettingsSection.Board), "Pieces" to AppRoute.SettingsDetail(SettingsSection.Pieces),
            "Sounds and Voice" to AppRoute.SettingsDetail(SettingsSection.Sounds), "Training" to AppRoute.SettingsDetail(SettingsSection.Training),
            "Appearance" to AppRoute.SettingsDetail(SettingsSection.Appearance),
            "Notifications" to AppRoute.SettingsDetail(SettingsSection.Notifications), "Account" to AppRoute.SettingsDetail(SettingsSection.Account),
            "Connected Accounts" to AppRoute.SettingsDetail(SettingsSection.Connected),
            "Membership" to AppRoute.SettingsDetail(SettingsSection.Membership), "Help" to AppRoute.Help(), "Contact" to AppRoute.Contact(),
            "Blocked Players" to AppRoute.BlockedPlayers, "How We Grade" to AppRoute.HowWeGrade,
            "Privacy Policy" to AppRoute.Legal(LegalDocument.Privacy), "Terms of Service" to AppRoute.Legal(LegalDocument.Terms),
            "Cookies and Analytics" to AppRoute.Legal(LegalDocument.Cookies), "Licences" to AppRoute.Legal(LegalDocument.Licenses),
        )
        for ((title, route) in rows) {
            // "Account" is also the name of a group.
            compose.onAllNodesWithText(title, substring = false, useUnmergedTree = false).let { nodes ->
                val found = nodes.fetchSemanticsNodes().indexOfFirst { hasClickAction().matches(it) }
                nodes[found].performScrollTo().performClick()
            }
            assertEquals(route, world.navigator.calls.last(), title)
        }
    }

    @Test
    fun `signing out asks first`() {
        show { SettingsScreen(world.list()) }
        tap("Sign Out")
        assertEquals(1, world.overlays.dialogs.size)
    }

    @Test
    fun `a board theme counts at once`() {
        show { BoardSettings() }
        compose.onNodeWithTag("theme-walnut").performClick()
        assertEquals(BoardTheme.Walnut, world.prefs.preferences.value.board.theme)
        compose.onNodeWithTag("theme-walnut").assertIsSelected()
        tap("Show legal moves")
        assertFalse(world.prefs.preferences.value.board.legalMoves)
    }

    @Test
    fun `sound, vibration and dark mode count at once`() {
        show { SoundPage(null, false) { _, _ -> } }
        tap("Vibration")
        assertFalse(world.prefs.preferences.value.sound.haptics)
        tap("Board sounds")
        compose.onNodeWithTag("test-Move").assertIsNotEnabled()
    }

    @Test
    fun `the appearance changes`() {
        show { AppearanceSettings() }
        compose.onNodeWithTag("appearance-dark").performClick()
        assertEquals(ThemeChoice.Dark, world.prefs.preferences.value.appearance.theme)
    }

    @Test
    fun `usage statistics can be allowed and withdrawn`() {
        show { AccountSettings(world.account()) }
        compose.onNodeWithTag("usage-statistics").performScrollTo().assertIsOff().performClick()
        assertEquals(listOf(true), world.consents)
    }

    @Test
    fun `the delete button waits for the typed name`() {
        lateinit var model: DeleteAccount
        show {
            val scope = rememberCoroutineScope()
            model = remember { DeleteAccount(scope, world.api, world.session, world.stepUp) }
            Column { DeleteSheet(model, {}, {}, {}) }
        }
        compose.onNodeWithTag("delete-final").assertIsNotEnabled()
        compose.onNodeWithTag("delete-confirm").performTextInput("knightowl_88")
        compose.onNodeWithTag("delete-final").assertIsEnabled()
    }

    @Test
    fun `notifications come with words of ours first`() {
        world = World(push = FakePush(PushAllowance.Unasked))
        show { NotificationSettings(world.notifications()) }
        compose.onNodeWithContentDescription("Mistakes due today by push").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Mistakes due today by email").assertIsOff().performClick()
        assertTrue(world.prefs.preferences.value.notifications.channels.mistakesDue.email)
        compose.onNodeWithTag("push-enable").performClick()
        assertEquals(AppRoute.NotificationPrompt(NotificationEntry.Settings), world.navigator.calls.last())
    }

    @Test
    fun `push is switched off for this phone alone`() {
        show { NotificationSettings(world.notifications()) }
        compose.onNodeWithContentDescription("Mistakes due today by push").assertIsOn()
        compose.onNodeWithTag("push-disable").performClick()
        assertTrue(world.prefs.device.value.pushOff)
        compose.onNodeWithTag("push-Off").assertIsDisplayed()
        // The choice for the other devices stays.
        assertTrue(world.prefs.preferences.value.notifications.channels.mistakesDue.push)
    }

    @Test
    fun `without a membership training explains itself`() {
        world = World("non-member")
        show { TrainingSettings(world.training()) }
        tap("See Membership")
        assertEquals(PaywallReason.TrialAvailable, world.navigator.calls.last())
        assertTrue(world.api.sent.none { it.path == "/api/train/prefs" })
    }

    @Test
    fun `an answer opens, a link stays on the page or leaves it`() {
        show { HelpScreen(null, HelpViewModel(world.api)) }
        compose.onNodeWithTag("help-search").assertIsDisplayed()
        tap("Can I connect Lichess?")
        compose.onNode(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Open")).assertIsDisplayed()
        compose.onNodeWithTag("contact-support").performScrollTo().performClick()
        assertEquals(AppRoute.Contact(), world.navigator.calls.last())
    }

    @Test
    fun `the licences are there without a connection`() {
        world.api.on("/api/content/legal/licenses") {
            throw ApiException(
                ApiError(ApiErrorCode.OFFLINE),
            )
        }
        show { LegalScreen(LegalDocument.Licenses, LegalViewModel(world.api, LegalDocument.Licenses)) }
        compose.onNodeWithTag("licence-Lucide").performScrollTo()
        compose.onNodeWithText("Lucide").performClick()
        compose.waitUntil { compose.onAllNodesWithText("ISC License", substring = true).fetchSemanticsNodes().size > 1 }
        compose.onNodeWithText("Needs a connection").performScrollTo().assertIsDisplayed()
    }
}
