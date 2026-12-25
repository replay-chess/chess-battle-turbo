package tech.playchess.replaychess

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.launch.DebugParts
import tech.playchess.replaychess.shell.OverlayState
import tech.playchess.replaychess.shell.cover.NoAccountPage
import tech.playchess.replaychess.shell.panel.SessionEndedPanel
import kotlin.test.assertEquals

/** The pages for a server that does not answer. No scenario leads to them: there the account always loads. */
@RunWith(AndroidJUnit4::class)
class SystemPagesTest {
    @get:Rule
    val compose = createComposeRule()

    private var error by mutableStateOf(ApiError(ApiErrorCode.INTERNAL, status = 500, requestId = "req_a1b2c3d4e5f6a7b8"))
    private var isOffline by mutableStateOf(false)
    private var signOuts = 0

    private fun showNoAccount(dark: Boolean) {
        val parts = DebugParts.of(ApplicationProvider.getApplicationContext())
        parts.options().fixtures = "member-default"
        compose.setContent {
            RcTheme(dark = dark) {
                CompositionLocalProvider(LocalAppServices provides parts.services(), LocalRcOverlays provides OverlayState()) {
                    Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
                        NoAccountPage(error, isOffline, isSigningOut = false, onSignOut = { signOuts++ })
                    }
                }
            }
        }
    }

    @Test
    fun anErrorOnOurSideHasANumberAndAWayOut() {
        showNoAccount(dark = false)
        compose.onNodeWithText("Your Account Didn’t Load").assertIsDisplayed()
        compose.onNodeWithText("Event ID a1b2c3d4e5f6").assertIsDisplayed()
        compose.onNodeWithText("Trying again usually fixes it.").assertIsDisplayed()
        compose.picture("no-account-500-light")
        compose.onNodeWithText("Try Again").assertIsEnabled().performClick()
        compose.waitUntil(10_000) { runCatching { compose.onNodeWithText("Still not working. Try again in a minute.").assertIsDisplayed() }.isSuccess }
        compose.onNodeWithText("Sign Out").performScrollTo().performClick()
        assertEquals(1, signOuts)
    }

    @Test
    fun tooManyRequestsCountDown() {
        error = ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 3)
        compose.mainClock.autoAdvance = false
        showNoAccount(dark = true)
        compose.mainClock.advanceTimeBy(100)
        compose.onNodeWithText("Slow Down a Little").assertIsDisplayed()
        compose.onNodeWithText("Try Again in 0:03").assertIsNotEnabled()
        compose.mainClock.advanceTimeBy(3_200)
        compose.onNodeWithText("Try Again").assertIsEnabled()
        compose.mainClock.autoAdvance = true
        compose.picture("no-account-429-dark")
    }

    @Test
    fun withoutANetworkThereIsNoEventNumber() {
        isOffline = true
        showNoAccount(dark = false)
        compose.onNodeWithText("Your Account loads when you’re back online.").assertIsDisplayed()
        compose.onNodeWithText("Event ID", substring = true).assertDoesNotExist()
        compose.picture("no-account-offline-light")
    }

    @Test
    fun anAddressThatIsNotConfirmed() {
        error = ApiError(ApiErrorCode.FORBIDDEN, status = 403, details = JsonObject(mapOf("kind" to JsonPrimitive("unverified_email"))))
        showNoAccount(dark = false)
        compose.onNodeWithText("Confirm Your Email").assertIsDisplayed()
        compose.picture("no-account-email-light")
    }

    @Test
    fun aGameIsNotNamedWhenTheSessionEnds() {
        val chosen = mutableListOf<Boolean>()
        compose.setContent { RcTheme(dark = false) { SessionEndedPanel(AppRoute.Game("g1"), onClose = { chosen += it }) } }
        compose.onNodeWithText("Your session ended, and your game goes on. Sign in to get back to the board.").assertIsDisplayed()
        compose.onNodeWithText("Returns to", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Sign In Again").performClick()
        compose.onNodeWithText("Use a Different Account").performClick()
        assertEquals(listOf(true, false), chosen)
    }
}
