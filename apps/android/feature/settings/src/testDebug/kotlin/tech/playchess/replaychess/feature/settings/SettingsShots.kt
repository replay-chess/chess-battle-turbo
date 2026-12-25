package tech.playchess.replaychess.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ContactTopic
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.feature.settings.account.AccountSettings
import tech.playchess.replaychess.feature.settings.account.DeleteAccount
import tech.playchess.replaychess.feature.settings.account.DeleteSheet
import tech.playchess.replaychess.feature.settings.account.EmailForm
import tech.playchess.replaychess.feature.settings.account.EmailSheet
import tech.playchess.replaychess.feature.settings.account.PasswordForm
import tech.playchess.replaychess.feature.settings.account.PasswordSheet
import tech.playchess.replaychess.feature.settings.account.UsernameForm
import tech.playchess.replaychess.feature.settings.account.UsernameSheet
import tech.playchess.replaychess.feature.settings.connected.ConnectedAccounts
import tech.playchess.replaychess.feature.settings.legal.LegalScreen
import tech.playchess.replaychess.feature.settings.legal.LegalViewModel
import tech.playchess.replaychess.feature.settings.list.SettingsScreen
import tech.playchess.replaychess.feature.settings.look.AppearanceSettings
import tech.playchess.replaychess.feature.settings.look.BoardSettings
import tech.playchess.replaychess.feature.settings.look.PieceSettings
import tech.playchess.replaychess.feature.settings.look.SoundPage
import tech.playchess.replaychess.feature.settings.notifications.NotificationSettings
import tech.playchess.replaychess.feature.settings.support.BlockedContent
import tech.playchess.replaychess.feature.settings.support.BlockedPlayersScreen
import tech.playchess.replaychess.feature.settings.support.BlockedState
import tech.playchess.replaychess.feature.settings.support.BlockedViewModel
import tech.playchess.replaychess.feature.settings.support.ContactScreen
import tech.playchess.replaychess.feature.settings.support.HelpScreen
import tech.playchess.replaychess.feature.settings.support.HelpViewModel
import tech.playchess.replaychess.feature.settings.support.HowWeGradeScreen
import tech.playchess.replaychess.feature.settings.training.TrainingSettings

private const val LONG = "w411dp-h2400dp-320dpi"
private const val SMALL = "w360dp-h3600dp-320dpi"

/** Pictures to look at: `./gradlew :feature:settings:recordRoborazziDebug`. They are in `build/shots`. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = LONG)
class SettingsShots {
    @get:Rule
    val compose = createComposeRule()
    private var world = World()

    private fun shot(name: String, dark: Boolean = false, scale: Float = 1f, act: () -> Unit = {}, content: @Composable () -> Unit) {
        compose.setContent { Stage(world, dark, scale, content) }
        compose.waitForIdle()
        act()
        // Whatever slides, fades or loads has ended.
        repeat(3) {
            compose.mainClock.advanceTimeBy(500)
            compose.waitForIdle()
        }
        compose.onRoot().captureRoboImage("build/shots/$name.png")
    }

    /** What stands in a sheet. */
    @Composable
    private fun Sheet(content: @Composable ColumnScope.() -> Unit) =
        Column(Modifier.padding(RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s16), content = content)

    @Test fun list() = shot("list") { SettingsScreen(world.list()) }

    @Test fun listDark() = shot("list-dark", dark = true) { SettingsScreen(world.list()) }

    @Config(qualifiers = SMALL)
    @Test fun listLarge() = shot("list-large", scale = 2f) { SettingsScreen(world.list()) }

    @Config(qualifiers = "w1280dp-h800dp-240dpi")
    @Test fun listTablet() = shot("list-tablet") { SettingsScreen(world.list()) }

    @Test fun board() = shot("board") { BoardSettings() }

    @Test fun boardDark() = shot("board-dark", dark = true) { BoardSettings() }

    @Config(qualifiers = SMALL)
    @Test fun boardLarge() = shot("board-large", scale = 2f) { BoardSettings() }

    @Test fun pieces() = shot("pieces") { PieceSettings() }

    @Test fun sounds() = shot("sounds") { SoundPage(null, false) { _, _ -> } }

    @Config(qualifiers = SMALL)
    @Test fun soundsLarge() = shot("sounds-large", dark = true, scale = 2f) { SoundPage(null, false) { _, _ -> } }

    @Test fun appearance() = shot("appearance", dark = true) { AppearanceSettings() }

    @Test fun appearanceLight() {
        world = World(prefs = FakePreferences(Preferences().let { it.copy(appearance = it.appearance.copy(theme = ThemeChoice.Light)) }))
        shot("appearance-light") { AppearanceSettings() }
    }

    @Test fun connected() = shot("connected") { ConnectedAccounts(world.connected()) }

    @Config(qualifiers = SMALL)
    @Test fun connectedLarge() = shot("connected-large", scale = 2f) { ConnectedAccounts(world.connected()) }

    @Test fun connectedNew() {
        world = World("new-user")
        shot("connected-new", dark = true) { ConnectedAccounts(world.connected()) }
    }

    @Test fun account() = shot("account") { AccountSettings(world.account()) }

    @Config(qualifiers = SMALL)
    @Test fun accountLarge() = shot("account-large", dark = true, scale = 2f) { AccountSettings(world.account()) }

    @Test fun sheets() = shot("sheets") {
        val scope = rememberCoroutineScope()
        val email = remember { EmailForm(scope, world.security, world.stepUp, { "knightowl@example.com" }) {} }
        val password = remember { PasswordForm(scope, world.security, world.stepUp) {} }
        val username = remember { UsernameForm(scope, world.api, "knightowl_88") {} }
        Sheet {
            EmailSheet(email)
            PasswordSheet(password)
            UsernameSheet(username)
        }
    }

    private fun deletion(scenario: String, name: String, scale: Float = 1f, dark: Boolean = false) {
        world = World(scenario)
        shot(name, dark, scale) {
            val scope = rememberCoroutineScope()
            val model = remember { DeleteAccount(scope, world.api, world.session, world.stepUp) }
            Sheet { DeleteSheet(model, {}, {}, {}) }
        }
    }

    @Test fun delete() = deletion("member-default", "delete")

    @Test fun deletePlay() = deletion("store-member-android", "delete-play", dark = true)

    @Config(qualifiers = SMALL)
    @Test fun deleteLarge() = deletion("store-member-android", "delete-large", scale = 2f)

    @Test fun training() = shot("training") { TrainingSettings(world.training()) }

    @Config(qualifiers = SMALL)
    @Test fun trainingLarge() = shot("training-large", dark = true, scale = 2f) { TrainingSettings(world.training()) }

    @Test fun trainingGate() {
        world = World("non-member")
        shot("training-gate") { TrainingSettings(world.training()) }
    }

    @Test fun notificationsOn() = shot("notifications") { NotificationSettings(world.notifications()) }

    @Test fun notificationsOff() {
        world = World(push = FakePush(PushAllowance.Unasked))
        shot("notifications-off", dark = true) { NotificationSettings(world.notifications()) }
    }

    @Config(qualifiers = SMALL)
    @Test fun notificationsLarge() {
        world = World(push = FakePush(PushAllowance.Blocked))
        shot("notifications-large", scale = 2f) { NotificationSettings(world.notifications()) }
    }

    @Test fun blocked() = shot("blocked") { BlockedPlayersScreen(BlockedViewModel(world.api)) }

    @Test fun blockedNobody() = shot("blocked-nobody", dark = true) { BlockedContent(BlockedState(emptyList()), {}, {}, {}) }

    @Config(qualifiers = SMALL)
    @Test fun blockedLarge() = shot("blocked-large", scale = 2f) { BlockedPlayersScreen(BlockedViewModel(world.api)) }

    @Test fun blockedOffline() = shot("blocked-offline") { BlockedContent(BlockedState(error = ApiError(ApiErrorCode.OFFLINE)), {}, {}, {}) }

    @Test fun help() = shot("help") {
        HelpScreen(null, HelpViewModel(world.api))
    }

    @Config(qualifiers = SMALL)
    @Test fun helpLarge() = shot("help-large", dark = true, scale = 2f) { HelpScreen("billing", HelpViewModel(world.api)) }

    @Test fun contact() = shot("contact") { ContactScreen(AppRoute.Contact(), world.contact()) }

    @Config(qualifiers = SMALL)
    @Test fun contactLarge() = shot("contact-large", dark = true, scale = 2f, act = { compose.onNodeWithTag("contact-send").performClick() }) {
        ContactScreen(AppRoute.Contact(), world.contact(AppRoute.Contact(ContactTopic.Bug)))
    }

    @Test fun contactSignedOut() {
        world = World("signed-out")
        shot("contact-signed-out") { ContactScreen(AppRoute.Contact(), world.contact()) }
    }

    @Test fun contactSent() {
        val model = world.contact()
        shot(
            "contact-sent",
            act = {
                model.message.setTextAndPlaceCursorAtEnd("Where are my games?")
                compose.onNodeWithTag("contact-send").performClick()
            },
        ) { ContactScreen(AppRoute.Contact(), model) }
    }

    private fun legal(document: LegalDocument, name: String, dark: Boolean = false, scale: Float = 1f, act: () -> Unit = {}) =
        shot(name, dark, scale, act) { LegalScreen(document, LegalViewModel(world.api, document)) }

    @Test fun privacy() = legal(LegalDocument.Privacy, "privacy") { compose.onNodeWithText("Contents").performClick() }

    @Test fun terms() = legal(LegalDocument.Terms, "terms", dark = true)

    @Config(qualifiers = SMALL)
    @Test fun cookiesLarge() = legal(LegalDocument.Cookies, "cookies-large", scale = 2f)

    @Test fun licences() = legal(LegalDocument.Licenses, "licences") { compose.onNodeWithTag("licence-Chal").performClick() }

    @Test fun grading() = shot("grading") { HowWeGradeScreen() }

    @Config(qualifiers = SMALL)
    @Test fun gradingLarge() = shot("grading-large", dark = true, scale = 2f, act = { compose.onNodeWithText("Accuracy").performClick() }) { HowWeGradeScreen() }
}
