package tech.playchess.replaychess.core.data.nav

import androidx.compose.runtime.Composable
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import kotlin.reflect.KClass

/**
 * The screens of one feature. Give Hilt one of these per feature and the shell finds it; nothing in `:app` changes:
 *
 * ```
 * class TrainScreens @Inject constructor() : FeatureScreens {
 *     override fun register(registry: ScreenRegistry) = with(registry) {
 *         screen<AppRoute.Train> { TrainHubScreen() }
 *         screen<AppRoute.SessionSummary> { route -> SessionSummaryScreen(route.ref) }
 *     }
 * }
 *
 * @Module @InstallIn(SingletonComponent::class)
 * interface TrainModule {
 *     @Binds @IntoSet fun screens(screens: TrainScreens): FeatureScreens
 * }
 * ```
 *
 * Each screen has its own view model store and saved state, so `hiltViewModel()` gives a new view model per screen on the
 * stack. The content fills the whole space the shell gives it; the shell draws the bars of `AppRoute.chrome` around it.
 */
fun interface FeatureScreens {
    fun register(registry: ScreenRegistry)
}

class ScreenRegistry(features: Iterable<FeatureScreens> = emptyList()) {
    private val screens = mutableMapOf<KClass<out AppRoute>, @Composable (AppRoute) -> Unit>()
    private val pages = mutableMapOf<SettingsSection, @Composable () -> Unit>()
    private val mutableLayers = mutableListOf<@Composable () -> Unit>()
    private val mutableNotices = mutableListOf<@Composable () -> Unit>()

    /** Drawn over every screen, for sheets that any screen can ask for: "Confirm It’s You". */
    val layers: List<@Composable () -> Unit> get() = mutableLayers

    /** Drawn under the top bar of every screen that has one: "Your last payment failed." */
    val notices: List<@Composable () -> Unit> get() = mutableNotices

    init {
        features.forEach { it.register(this) }
    }

    inline fun <reified R : AppRoute> screen(noinline content: @Composable (route: R) -> Unit) {
        add(R::class) { route -> content(route as R) }
    }

    fun layer(content: @Composable () -> Unit) {
        mutableLayers += content
    }

    fun notice(content: @Composable () -> Unit) {
        mutableNotices += content
    }

    fun add(type: KClass<out AppRoute>, content: @Composable (AppRoute) -> Unit) {
        check(type !in screens) { "Two features registered a screen for ${type.simpleName}" }
        screens[type] = content
    }

    /** One page of `AppRoute.SettingsDetail`: Membership belongs to another feature than the rest. */
    fun settings(section: SettingsSection, content: @Composable () -> Unit) {
        check(section !in pages) { "Two features registered the settings page ${section.key}" }
        pages[section] = content
    }

    /** For tests: something else in the place of a screen. Call it before the screen opens. */
    fun replace(type: KClass<out AppRoute>, content: @Composable (AppRoute) -> Unit) {
        screens[type] = content
    }

    /** For the test that looks for a route without a screen. */
    fun isRegistered(type: KClass<*>): Boolean = screens.keys.any { it == type }

    /** Null: no feature has this screen yet. */
    fun contentFor(route: AppRoute): (@Composable (AppRoute) -> Unit)? {
        val page = (route as? AppRoute.SettingsDetail)?.let { pages[it.section] }
        return if (page != null) ({ page() }) else screens[route::class]
    }
}
