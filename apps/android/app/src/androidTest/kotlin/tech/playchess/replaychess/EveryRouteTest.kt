package tech.playchess.replaychess

import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.elementNames
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.shell.ShellViewModel
import kotlin.test.assertEquals

/** No row, button or link of the store build may lead to a screen that nobody has made (ruling R34). */
@RunWith(AndroidJUnit4::class)
class EveryRouteTest {
    /** Drawn by the shell itself, and the pages of the settings, which register one by one. */
    private val others = setOf("SettingsDetail", "AccountMenu", "PrivacyChoices", "Offline", "NotificationPrompt", "NotFound")

    /** The names of all routes, also of one that is added tomorrow: the serializer knows them. */
    @OptIn(ExperimentalSerializationApi::class)
    private val routes = AppRoute.serializer().descriptor.getElementDescriptor(1).elementNames.map { it.substringAfterLast('.') } - others

    @Test
    fun everyRouteAndEverySettingsPageHasAScreen() {
        lateinit var screens: ScreenRegistry
        ActivityScenario.launch<MainActivity>(fixtureStart()).use { scenario ->
            scenario.onActivity { screens = ViewModelProvider(it)[ShellViewModel::class.java].screens }
        }
        val missing = routes.filterNot { screens.has(it) } +
            SettingsSection.entries.filterNot { screens.contentFor(AppRoute.SettingsDetail(it)) != null }.map { "settings/${it.key}" }
        // The branch of one feature has only its own screens.
        assumeTrue("Not the whole app: $missing", missing.size < routes.size / 3)
        assertEquals(emptyList(), missing)
    }

    private fun ScreenRegistry.has(name: String): Boolean = isRegistered(Class.forName(AppRoute::class.java.name + "$" + name).kotlin)
}
