package tech.playchess.replaychess.feature.profile

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.model.ProfileAccess
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.edit.EditActions
import tech.playchess.replaychess.feature.profile.edit.EditProfileContent
import tech.playchess.replaychess.feature.profile.edit.EditState
import tech.playchess.replaychess.feature.profile.page.Page
import tech.playchess.replaychess.feature.profile.page.ProfileActions
import tech.playchess.replaychess.feature.profile.page.ProfileContent
import tech.playchess.replaychess.feature.profile.page.ProfileState
import tech.playchess.replaychess.feature.profile.report.ReportContent
import tech.playchess.replaychess.feature.profile.report.ReportForm
import tech.playchess.replaychess.feature.profile.report.ReportState

/** Pictures to look at: `./gradlew :feature:profile:recordRoborazziDebug`. They are in `build/shots`. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h2200dp-320dpi")
class ProfileShots {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, dark: Boolean = false, fontScale: Float = 1f, content: @Composable () -> Unit) {
        compose.setContent { Stage(dark, fontScale, content = content) }
        compose.onRoot().captureRoboImage("build/shots/$name.png")
    }

    private fun page(name: String, state: ProfileState, tab: ProfileTab = ProfileTab.Overview, online: PlayerPresence? = null, dark: Boolean = false, scale: Float = 1f) =
        shot(name, dark, scale) { ProfileContent(state, tab, online, {}, ProfileActions()) }

    @Test fun ownLight() = page("own-light", Samples.own())

    @Test fun ownDark() = page("own-dark", Samples.own(), dark = true)

    @Config(qualifiers = "w360dp-h3200dp-320dpi")
    @Test fun ownLarge() = page("own-large", Samples.own(), scale = 2f)

    @Test fun games() = page("games", Samples.own(), ProfileTab.Games)

    @Test fun stats() = page("stats", Samples.own(), ProfileTab.Stats)

    @Config(qualifiers = "w360dp-h3200dp-320dpi")
    @Test fun statsLarge() = page("stats-large", Samples.own(), ProfileTab.Stats, dark = true, scale = 2f)

    @Test fun milestones() = page("milestones", Samples.own(), ProfileTab.Milestones, dark = true)

    @Test fun other() = page(
        "other", Samples.other(),
        online = PlayerPresence("r", true, PlayerPresence.Activity("game", "g", "Blitz 5+3", spectatable = true)),
    )

    @Config(qualifiers = "w360dp-h3200dp-320dpi")
    @Test fun otherLarge() = page("other-large", Samples.other(), scale = 2f)

    @Test fun guest() = page("guest", Samples.other().copy(viewer = null, me = null, signedIn = false), dark = true)

    @Test fun blocked() = page("blocked", Samples.other().let { it.copy(viewer = it.viewer!!.copy(blocked = true, canChallenge = false)) })

    @Test fun private() = page(
        "private", Samples.other().copy(page = Page.Loaded(Samples.otherProfile.copy(access = ProfileAccess.Limited, overview = null)), viewer = null),
    )

    @Test fun loading() = page("loading", Samples.own().copy(page = Page.Loading))

    @Config(qualifiers = "w800dp-h1280dp-240dpi")
    @Test fun tablet() = page("tablet", Samples.own())

    private fun edit(name: String, dark: Boolean, scale: Float = 1f) = shot(name, dark, scale) {
        EditProfileContent(
            EditState(saved = Samples.form, country = Samples.form.countryCode, visibility = Samples.form.visibility),
            TextFieldState(Samples.form.displayName), TextFieldState("I like chess.com"), "seed", EditActions(),
        )
    }

    @Test fun editLight() = edit("edit-light", dark = false)

    @Config(qualifiers = "w360dp-h3200dp-320dpi")
    @Test fun editLarge() = edit("edit-large", dark = true, scale = 2f)

    private fun report(name: String, state: ReportState, dark: Boolean = false, scale: Float = 1f) =
        shot(name, dark, scale) { ReportContent(state, TextFieldState(), {}, {}, {}) }

    private val player = ReportForm(ReportTarget.Player("r", "Martin K", "martin_k"))

    @Test fun report() = report("report", ReportState(player, games = Samples.other().viewer!!.h2h!!.recent, blocked = false))

    @Test fun reportSent() = report("report-sent", ReportState(player, sent = true, blocked = false), dark = true)
}
