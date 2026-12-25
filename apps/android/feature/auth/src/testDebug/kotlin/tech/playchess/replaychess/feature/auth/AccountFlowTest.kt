package tech.playchess.replaychess.feature.auth

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import tech.playchess.replaychess.core.data.fixture.FixtureStore
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.onboarding.FixtureLichess
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingContent
import tech.playchess.replaychess.feature.auth.onboarding.OnboardingViewModel
import tech.playchess.replaychess.feature.auth.signin.AuthFlowContent
import tech.playchess.replaychess.feature.auth.signin.AuthFlowViewModel
import tech.playchess.replaychess.feature.auth.signin.AuthPage
import tech.playchess.replaychess.feature.auth.signin.FixtureAuthGateway

/** The way of a new person, with taps, on the answers of the scenario `new-user`. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h820dp-420dpi")
class AccountFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val navigator = FakeNavigator()

    private fun tap(tag: String) {
        wait(tag)
        compose.onNodeWithTag(tag).performClick()
    }

    private fun wait(tag: String) = compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun `an account is made with an email and its code`() {
        val model = AuthFlowViewModel(FixtureAuthGateway(pauseMillis = 0), SavedStateHandle())
        model.open(AuthPage.Welcome, AuthPage.Welcome)
        compose.setContent {
            CompositionLocalProvider(LocalNavigator provides navigator, LocalRcOverlays provides NoOverlays) {
                val state by model.state.collectAsStateWithLifecycle()
                RcTheme { AuthFlowContent(state, model) { model.close() } }
            }
        }
        tap("welcome-signup")
        wait("auth-email")
        compose.onNodeWithTag("auth-email").performScrollTo().performTextInput("new@example.com")
        compose.onNodeWithTag("auth-password").performScrollTo().performTextInput("short")
        compose.onNodeWithTag("auth-submit").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("8 or more characters", substring = true, useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("auth-password").performScrollTo().performTextInput(" is not enough")
        compose.onNodeWithTag("auth-submit").performScrollTo().performClick()
        wait("auth-code")
        compose.onNodeWithTag("auth-code").performTextInput("111111")
        compose.waitUntil(5_000) { model.state.value.problem != null && !model.state.value.isBusy }
        compose.waitForIdle()
        // The keyboard stays, and what is typed next takes the place of the wrong code.
        compose.onNodeWithTag("auth-code").assertIsFocused().performTextInput(FixtureAuthGateway.CODE)
        compose.waitUntil(5_000) { model.state.value.isDone }
    }

    @Test
    fun `the set-up from the first page to the end`() {
        val api = FakeApi()
        val session = FakeSession(fixtureOf<MeData>("new-user", "GET_api_me"))
        val scope = CoroutineScope(Dispatchers.Main)
        api.on("/api/accounts/chesscom/lookup", "new-user", "POST_api_accounts_chesscom_lookup")
        api.on("/api/accounts/chesscom/preview", "member-default", "GET_api_accounts_chesscom_preview")
        api.on("/api/accounts/chesscom", "new-user", "POST_api_accounts_chesscom")
        api.on("/api/me/onboarding", "new-user", "PATCH_api_me_onboarding")
        api.on("/api/import/status", "new-user", "GET_api_import_status")
        api.on("/api/billing/iap/google", "new-user", "POST_api_billing_iap_google")
        val center = PurchaseCenter(true, FixtureStore(pauseMillis = 0), api, session, FakeAnalytics(), scope).also { it.start(MutableStateFlow(true)) }
        val returns = LichessReturns("https://site.test")
        val config = AppConfig("https://site.test", "", "", "dev", "1", 1, storePurchases = true)
        val model = OnboardingViewModel(
            null, api, session, center, FixtureLichess(returns), returns, FakePreferences(), FakeAnalytics(), FakeClock(1_798_137_000_000), config,
            SavedStateHandle(), scope,
        )
        compose.setContent {
            CompositionLocalProvider(LocalNavigator provides navigator, LocalRcOverlays provides NoOverlays) {
                val state by model.state.collectAsStateWithLifecycle()
                RcTheme { OnboardingContent(state, model) }
            }
        }
        tap("onboarding-next")
        wait("link-username")
        compose.onNodeWithTag("link-username").performScrollTo().performTextInput("knightowl_88")
        compose.onNodeWithTag("link-lookup").performScrollTo().performClick()
        wait("link-found")
        tap("onboarding-next")
        wait("confirm-profile")
        compose.waitForIdle()
        tap("onboarding-next")
        wait("level-r800_1200")
        tap("onboarding-next")
        wait("goal-stop_blundering")
        compose.onNodeWithTag("goal-stop_blundering").performScrollTo().performClick()
        compose.onNodeWithTag("goal-study_legends").performScrollTo().performClick()
        // Without a goal there is nothing to go on with.
        compose.onNodeWithTag("onboarding-next").assertIsNotEnabled()
        compose.onNodeWithTag("goal-stop_blundering").performScrollTo().performClick()
        tap("onboarding-next")
        wait("plan-buy")
        compose.onNodeWithTag("plan-buy").assertTextContains("Start 7-Day Free Trial")
        api.on("/api/me/onboarding", "new-user", "PATCH_api_me_onboarding__complete=true")
        session.server = fixtureOf<MeData>("trial", "GET_api_me").let { it.copy(onboarding = session.me.onboarding, user = it.user.copy(onboarded = false)) }
        tap("plan-buy")
        wait("done-legend")
        compose.waitUntil(5_000) { model.state.value.canLeave }
        tap("onboarding-next")
        compose.waitForIdle()
        assertTrue(session.me.user.onboarded)
        assertEquals(1, api.sentTo("/api/billing/iap/google").size)
    }
}
