package tech.playchess.replaychess.feature.membership

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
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
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.membership.manage.LeavingContent
import tech.playchess.replaychess.feature.membership.manage.MembershipContent
import tech.playchess.replaychess.feature.membership.manage.MembershipViewModel
import tech.playchess.replaychess.feature.membership.paywall.PaywallContent
import tech.playchess.replaychess.feature.membership.paywall.PaywallViewModel

/** Buying a membership and leaving one, with taps, on the answers of the fixtures. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h820dp-420dpi")
class MembershipFlowTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val navigator = FakeNavigator()
    private val api = FakeApi()
    private val clock = FakeClock(1_798_137_000_000)

    private fun center(session: FakeSession, store: FixtureStore) =
        PurchaseCenter(true, store, api, session, FakeAnalytics(), CoroutineScope(Dispatchers.Main)).also { it.start(MutableStateFlow(true)) }

    private fun show(content: @Composable () -> Unit) = compose.setContent {
        CompositionLocalProvider(LocalNavigator provides navigator, LocalRcOverlays provides NoOverlays) { RcTheme { content() } }
    }

    private fun wait(tag: String) = compose.waitUntil(5_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun `a trial is bought`() {
        val session = FakeSession(fixtureOf<MeData>("new-user", "GET_api_me"))
        api.on("/api/billing/iap/google") {
            session.server = fixtureOf<MeData>("trial", "GET_api_me")
            fixture("new-user", "POST_api_billing_iap_google")
        }
        val haptics = object : Haptics {
            override fun perform(cue: HapticCue) = Unit
        }
        val model = PaywallViewModel(PaywallReason.TrialAvailable, "/train", session, center(session, FixtureStore(pauseMillis = 0)), clock, haptics)
        show {
            val state by model.state.collectAsStateWithLifecycle()
            PaywallContent(state, model) {}
        }
        wait("paywall-buy")
        compose.onNodeWithText("Yearly").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("$50.00").assertExists()
        compose.onNodeWithTag("paywall-buy").assertTextContains("Start 7-Day Free Trial").performClick()
        wait("paywall-continue")
        compose.onNodeWithTag("paywall-welcome").assertExists()
        compose.onNodeWithTag("paywall-continue").performClick()
        assertEquals(listOf<Any>("pop"), navigator.calls)
    }

    @Test
    fun `a membership of the website is cancelled`() {
        val session = FakeSession(fixtureOf<MeData>("member-default", "GET_api_me"))
        api.on("/api/billing/membership", "member-default", "GET_api_billing_membership")
        api.on("/api/subscription/cancel", "member-default", "POST_api_subscription_cancel")
        val model = MembershipViewModel(api, session, center(session, FixtureStore(pauseMillis = 0)), clock)
        show {
            val state by model.state.collectAsStateWithLifecycle()
            val leaving = state.leaving
            if (leaving == null) {
                MembershipContent(state, model) {}
            } else {
                Column(Modifier.verticalScroll(rememberScrollState())) { LeavingContent(leaving, model) }
            }
        }
        wait("membership-other")
        compose.onNodeWithTag("membership-other").performScrollTo().performClick()
        compose.waitForIdle()
        if (compose.onAllNodesWithTag("cancel-continue").fetchSemanticsNodes().isNotEmpty()) {
            compose.onNodeWithTag("cancel-continue").performScrollTo().performClick()
        }
        wait("cancel-confirm")
        compose.onNodeWithTag("cancel-confirm").assertIsNotEnabled()
        compose.onNodeWithTag("cancel-reason-too_expensive").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("cancel-confirm").performScrollTo().performClick()
        wait("cancel-done")
        assertTrue(api.sentTo("/api/subscription/cancel").single().body.toString().contains("too_expensive"))
        compose.onNodeWithTag("cancel-done").performScrollTo().performClick()
        wait("membership-title")
    }
}
