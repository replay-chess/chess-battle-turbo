package tech.playchess.replaychess

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.navigation.AppNavigator
import tech.playchess.replaychess.navigation.Gate
import tech.playchess.replaychess.shell.ShellViewModel
import kotlin.reflect.KClass
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Every address that the manifest claims, as the system hands it over: to an app that starts, and to one that runs. */
@RunWith(AndroidJUnit4::class)
class LinksTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private val screens: Map<String, KClass<out AppRoute>> = mapOf(
        "/home" to AppRoute.Home::class,
        "/play" to AppRoute.Play::class,
        "/play/legend/tal-botvinnik-1960" to AppRoute.LegendGame::class,
        "/play/friend/8KQ2XM7P" to AppRoute.ChallengeShare::class,
        "/join/8KQ2XM7P" to AppRoute.ChallengeInvite::class,
        "/game/cmdh0abcdefghijklmnopqrst" to AppRoute.Game::class,
        "/tournaments" to AppRoute.Tournaments::class,
        "/t/friday-blitz" to AppRoute.Tournament::class,
        "/review/cmdh0abcdefghijklmnopqrst" to AppRoute.Review::class,
        "/train" to AppRoute.Train::class,
        "/train/bank?view=due" to AppRoute.MistakeBank::class,
        "/train/weakness" to AppRoute.WeaknessProfile::class,
        "/games" to AppRoute.Games::class,
        "/settings" to AppRoute.Settings::class,
        "/settings/board" to AppRoute.SettingsDetail::class,
        "/coach" to AppRoute.Coach::class,
        "/legends" to AppRoute.Learn::class,
        "/legends/mikhail-tal" to AppRoute.Legend::class,
        "/openings" to AppRoute.Learn::class,
        "/openings/sicilian-najdorf" to AppRoute.Opening::class,
        "/@knightowl_88" to AppRoute.Player::class,
        "/profile" to AppRoute.Profile::class,
        "/train/nothing/here" to AppRoute.NotFound::class,
    )

    private fun intent(link: String) = fixtureStart().setAction(Intent.ACTION_VIEW).setData(Uri.parse(link)).apply { removeExtra("rc_route") }

    private fun ActivityScenario<MainActivity>.navigator(): AppNavigator {
        lateinit var found: AppNavigator
        onActivity { found = ViewModelProvider(it)[ShellViewModel::class.java].navigator }
        return found
    }

    private fun AppNavigator.settles(on: KClass<out AppRoute>, link: String) {
        // The page of a legend's game makes the game and goes on to it.
        fun AppRoute.isIt() = on.isInstance(this) || on == AppRoute.LegendGame::class && this is AppRoute.Game
        val until = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < until && !(gate == Gate.Open && decided && current.route.isIt())) Thread.sleep(20)
        assertTrue(current.route.isIt(), "$link opened ${current.route}")
    }

    @Test
    fun aLinkStartsTheAppOnItsScreen() {
        for ((path, screen) in screens) {
            ActivityScenario.launch<MainActivity>(intent("https://www.playchess.tech$path")).use { it.navigator().settles(screen, path) }
        }
    }

    @Test
    fun aLinkFindsTheRunningApp() = ActivityScenario.launch<MainActivity>(fixtureStart()).use { scenario ->
        val navigator = scenario.navigator()
        lateinit var first: Intent
        scenario.onActivity { first = it.intent }
        navigator.settles(AppRoute.Home::class, "start")
        for ((path, screen) in screens) {
            for (start in listOf("https://www.playchess.tech", "replaychess:/", "tech.playchess.app:/")) {
                context.startActivity(intent(start + path).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).setClass(context, MainActivity::class.java))
                navigator.settles(screen, start + path)
                if (navigator.current.route.chrome == RouteChrome.TabRoot) assertNull(navigator.below(navigator.current), path)
            }
        }
        // Back always ends on Home, whatever came before.
        scenario.onActivity { activity ->
            repeat(100) { navigator.pop() }
            // The scenario knows its activity by the intent that started it.
            activity.intent = first
        }
        assertTrue(navigator.current.route is AppRoute.Home)
    }
}
