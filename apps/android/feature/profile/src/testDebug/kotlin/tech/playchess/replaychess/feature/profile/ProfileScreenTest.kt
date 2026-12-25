package tech.playchess.replaychess.feature.profile

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.ProfileAccess
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.edit.EditActions
import tech.playchess.replaychess.feature.profile.edit.EditProfileContent
import tech.playchess.replaychess.feature.profile.edit.EditState
import tech.playchess.replaychess.feature.profile.page.Page
import tech.playchess.replaychess.feature.profile.page.ProfileActions
import tech.playchess.replaychess.feature.profile.page.ProfileContent
import tech.playchess.replaychess.feature.profile.page.ProfileState
import tech.playchess.replaychess.feature.profile.page.Who
import tech.playchess.replaychess.feature.profile.page.menuItems
import tech.playchess.replaychess.feature.profile.report.ReportContent
import tech.playchess.replaychess.feature.profile.report.ReportForm
import tech.playchess.replaychess.feature.profile.report.ReportState
import kotlin.test.assertEquals

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp-420dpi")
class ProfileScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val navigator = FakeNavigator()

    @Test
    fun `the main way through the own profile`() {
        var tab by mutableStateOf(ProfileTab.Overview)
        compose.setContent { Stage(navigator = navigator) { ProfileContent(Samples.own(), tab, null, { tab = it }, ProfileActions()) } }
        compose.onNodeWithTag("profile-edit").performClick()
        compose.onNodeWithText("See Weakness Profile").performClick()
        compose.onNodeWithTag("profile").performScrollToNode(hasText("RECENT GAMES", ignoreCase = true))
        compose.onAllNodesWithTag("profile-game").onFirst().performClick()
        val game = Samples.ownProfile.overview!!.recentGames[0].ref
        assertEquals(listOf<Any>(AppRoute.ProfileEdit, AppRoute.WeaknessProfile(), AppRoute.Review(game)), navigator.calls)
        compose.onNodeWithTag("profile-tab-milestones").performClick()
        assertEquals(ProfileTab.Milestones, tab)
        compose.onNodeWithTag("profile").performScrollToNode(hasText("Next", ignoreCase = true))
        compose.onNodeWithTag("profile-tab-stats").assertIsDisplayed().performClick()
        compose.onNodeWithTag("profile-stats").assertIsDisplayed()
        compose.onNodeWithTag("profile-tab-games").performClick()
        compose.onNodeWithText("Wins").assertHasClickAction()
        compose.onNodeWithText("Filters and Export").performClick()
        assertEquals(AppRoute.Games(), navigator.calls.last())
    }

    @Test
    fun `another player is challenged and watched`() {
        val online = PlayerPresence("r", online = true, activity = PlayerPresence.Activity("game", "live-1", "Blitz 5+3", spectatable = true))
        show(Samples.other(), online)
        compose.onNodeWithText("Online now · playing Blitz 5+3", ignoreCase = true).assertIsDisplayed()
        compose.onNodeWithText("Challenge").performClick()
        compose.onNodeWithText("Watch Live").performClick()
        assertEquals(listOf<Any>(AppRoute.Play(PlaySetup(PlayTab.Friend, opponent = "martin_k")), AppRoute.Game("live-1")), navigator.calls)
    }

    @Test
    fun `a blocked player can be unblocked and not challenged`() {
        var unblocked = 0
        val state = Samples.other().let { it.copy(viewer = it.viewer!!.copy(blocked = true, canChallenge = false)) }
        compose.setContent { Stage { ProfileContent(state, ProfileTab.Overview, null, {}, ProfileActions(unblock = { unblocked++ })) } }
        compose.onNodeWithText("Unblock").performClick()
        assertEquals(1, unblocked)
        compose.onNodeWithText("Challenge").assertDoesNotExist()
    }

    @Test
    fun `a private profile shows no tabs`() {
        val profile = Samples.otherProfile.copy(access = ProfileAccess.Limited, overview = null)
        show(Samples.other().copy(page = Page.Loaded(profile), viewer = null))
        compose.onNodeWithText("This Profile Is Private").assertIsDisplayed()
        compose.onNodeWithTag("profile-tabs").assertDoesNotExist()
    }

    @Test
    fun `a guest is asked to make an account`() {
        show(Samples.other().copy(viewer = null, me = null, signedIn = false))
        compose.onNodeWithText("Start Coaching").performClick()
        compose.onNodeWithText("I Have an Account").performClick()
        assertEquals(listOf<Any>(AppRoute.SignUp(), AppRoute.SignIn()), navigator.calls)
    }

    @Test
    fun `an empty profile leads to a game and to an import`() {
        val api = FixtureApi("empty")
        val profile = runBlocking { api.send(ProfileApi.overview()).data }
        show(ProfileState(Who.Me, Page.Loaded(profile), signedIn = true, me = FakeSession.of(api).state.value.me))
        compose.onNodeWithTag("profile").performScrollToNode(hasText("Play a Game"))
        compose.onNodeWithText("Play a Game").performClick()
        assertEquals(AppTab.Play, navigator.calls.last())
    }

    @Test
    fun `the menu has what fits the person`() {
        fun labels(state: ProfileState) = menuItems(state, navigator, {}, {}, {}).map { it.label }
        assertEquals(listOf("Share Profile Link", "See It as Others Do", "Settings", "Membership"), labels(Samples.own()))
        val name = Samples.other().name
        assertEquals(listOf("Share Profile Link", "Report $name", "Block $name"), labels(Samples.other()))
        assertEquals(listOf("Share Profile Link", "Report $name"), labels(Samples.other().copy(signedIn = false, me = null, viewer = null)))
    }

    @Test
    fun `saving needs a change that keeps the rules`() {
        val name = TextFieldState(Samples.form.displayName)
        val bio = TextFieldState(Samples.form.bio.orEmpty())
        var saved = 0
        val state = EditState(saved = Samples.form, country = Samples.form.countryCode, visibility = Samples.form.visibility)
        compose.setContent { Stage { EditProfileContent(state, name, bio, "seed", EditActions(save = { saved++ })) } }
        compose.onNodeWithTag("edit-save").assertIsNotEnabled()
        compose.onNodeWithTag("edit-name").performTextReplacement("Anna_")
        compose.onNodeWithTag("edit-save").assertIsNotEnabled()
        compose.onNodeWithText("Fix the highlighted fields to save.").assertIsDisplayed()
        compose.onNodeWithTag("edit-name").performTextReplacement("Anna B")
        compose.onNodeWithText("You have unsaved changes.").assertIsDisplayed()
        compose.onNodeWithTag("edit-save").assertIsEnabled().performClick()
        assertEquals(1, saved)
    }

    @Test
    fun `the report sheet sends and then offers to block`() {
        var state by mutableStateOf(ReportState(ReportForm(ReportTarget.Player("r", "Martin K", "martin_k")), blocked = false))
        val note = TextFieldState()
        compose.setContent {
            Stage(navigator = navigator) { ReportContent(state, note, { state = state.copy(form = it(state.form)) }, { state = state.copy(sent = true) }, {}) }
        }
        compose.onNodeWithText("Abuse").performClick()
        compose.onNodeWithTag("report-send").performScrollToAndClick()
        compose.onNodeWithText("Report Sent").assertExists()
        compose.onNodeWithText("Block Martin K").assertHasClickAction()
        compose.onNodeWithText("Done").performScrollToAndClick()
        assertEquals(listOf<Any>("pop"), navigator.calls)
    }

    @Test
    fun `with the largest text every action is still there`() {
        compose.setContent { Stage(fontScale = 2f, navigator = navigator) { ProfileContent(Samples.other(), ProfileTab.Overview, null, {}, ProfileActions()) } }
        compose.onNodeWithTag("profile-challenge").assertHasClickAction()
        compose.onNodeWithTag("profile").performScrollToNode(hasText("Review Your Last Game Together"))
        compose.onNodeWithText("Review Your Last Game Together").assertHasClickAction()
    }

    private fun show(state: ProfileState, online: PlayerPresence? = null) = compose.setContent {
        Stage(navigator = navigator) { ProfileContent(state, ProfileTab.Overview, online, {}, ProfileActions()) }
    }
}

private fun SemanticsNodeInteraction.performScrollToAndClick() {
    performScrollTo()
    performClick()
}
