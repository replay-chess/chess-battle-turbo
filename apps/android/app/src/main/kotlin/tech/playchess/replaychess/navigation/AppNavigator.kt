package tech.playchess.replaychess.navigation

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.LinkTarget
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.RouteChrome
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.route.chrome
import tech.playchess.replaychess.core.data.route.isTabRoot
import tech.playchess.replaychess.core.data.route.tab
import tech.playchess.replaychess.core.data.route.webPath
import tech.playchess.replaychess.core.data.route.worksSignedOut

/** One screen on a stack. Its [id] is never used twice, so the same route can be open more than once. */
@Serializable
data class StackEntry(
    val id: Long,
    val route: AppRoute,
    /** Opened with `present`: it comes from below. */
    val presented: Boolean = false,
)

/** Who may go where (`02` section 6.1). */
enum class Gate {
    /** The tabs. */
    Open,

    /** Sign-in, and the screens that need no account. */
    SignedOut,

    /** Signed in, but the first set-up is not finished. */
    Onboarding,
}

/**
 * The stacks of the app: one per tab, and one in front of the tabs while the [gate] is closed. Back from the first screen of
 * a tab goes to Home, and back from Home leaves the app.
 */
@Stable
class AppNavigator(private val links: RouteParser, saved: String? = null) : Navigator {
    private val state: Saved = saved?.let { runCatching { SaveFormat.decodeFromString<Saved>(it) }.getOrNull() } ?: Saved()
    private var nextId = state.nextId

    private val stacks: Map<AppTab, SnapshotStateList<StackEntry>> = AppTab.entries.associateWith { tab ->
        val entries = state.stacks[tab].orEmpty().ifEmpty { listOf(entry(tab.root)) }
        mutableStateListOf(*entries.toTypedArray())
    }
    private val gateStack: SnapshotStateList<StackEntry> = mutableStateListOf(*state.gateStack.toTypedArray())

    var tab: AppTab by mutableStateOf(state.tab)
        private set

    var gate: Gate by mutableStateOf(state.gate)
        private set

    /** The route in the bottom sheet. */
    var sheet: AppRoute? by mutableStateOf(null)
        private set

    /** False until the session is known for the first time: what is open then came in with a link. */
    private var decided = state.decided

    /** Where to go when the gate opens. */
    private var waiting: AppRoute? by mutableStateOf(state.waiting)

    override val routeAfterSignIn: AppRoute?
        get() = if (gate == Gate.SignedOut) wanted() else null

    private val outside = Channel<LinkTarget>(Channel.BUFFERED)

    /** Links that the activity must open: our own pages in the in-app browser, the rest outside. */
    val outsideLinks: Flow<LinkTarget> = outside.receiveAsFlow()

    /** Every screen that Back can reach, the visible one last. */
    val visibleStack: List<StackEntry>
        get() = when {
            gate != Gate.Open -> gateStack
            tab == AppTab.Home -> stacks.getValue(AppTab.Home)
            else -> stacks.getValue(AppTab.Home) + stacks.getValue(tab)
        }

    /** Every screen that keeps its state, also those of the tabs that are not shown. */
    val allEntries: List<StackEntry>
        get() = AppTab.entries.flatMap { stacks.getValue(it) } + gateStack

    val current: StackEntry
        get() = visibleStack.last()

    /** A game is on the screen: nothing may cover it or lead away from it. */
    val showsGame: Boolean
        get() = gate == Gate.Open && current.route is AppRoute.Game

    /** The screen Back shows, or null on the first one of a stack. */
    fun below(entry: StackEntry): StackEntry? {
        val stack = (stacks.values + listOf(gateStack)).firstOrNull { entry in it } ?: return null
        return stack.getOrNull(stack.indexOf(entry) - 1)
    }

    override fun push(route: AppRoute) = go(route, presented = false)

    override fun present(route: AppRoute) {
        if (route.chrome == RouteChrome.Sheet) sheet = route else go(route, presented = true)
    }

    override fun replace(route: AppRoute) {
        sheet = null
        val stack = currentStack()
        if (stack.size <= 1 || route.isTabRoot || !mayOpen(route)) return push(route)
        stack[stack.lastIndex] = entry(route, stack.last().presented)
    }

    override fun pop() {
        val stack = currentStack()
        when {
            sheet != null -> sheet = null
            stack.size > 1 -> stack.removeAt(stack.lastIndex)
            gate == Gate.Open -> tab = AppTab.Home
        }
    }

    override fun switchTab(tab: AppTab) {
        sheet = null
        if (gate != Gate.Open) return push(tab.root)
        if (this.tab == tab) backToRoot(tab) else this.tab = tab
    }

    override fun showPaywall(reason: PaywallReason) =
        present(AppRoute.Paywall(reason, returnTo = current.route.webPath))

    override fun open(link: String): Boolean {
        when (val target = links.parse(link)) {
            null -> return false
            is LinkTarget.Screen -> if (target.route.chrome == RouteChrome.Sheet) present(target.route) else push(target.route)
            else -> outside.trySend(target)
        }
        return true
    }

    override fun openSystemURL(url: String) {
        outside.trySend(LinkTarget.External(url))
    }

    fun closeSheet() {
        sheet = null
    }

    /**
     * A link from outside the app: a web link, a push message, another app. It selects the tab the screen belongs to, so that
     * Back leads to a place that makes sense. Never leaves the app for another site.
     */
    fun openFromOutside(link: String, fallback: AppRoute = AppRoute.Home) {
        val target = links.parse(link)
        if (target is LinkTarget.SitePage) {
            outside.trySend(target)
            return
        }
        val route = (target as? LinkTarget.Screen)?.route ?: fallback
        sheet = null
        val home = route.tab
        if (gate == Gate.Open && home != null) {
            backToRoot(home)
            tab = home
        }
        push(route)
    }

    /** Called when the session changes. Opening the gate continues with what the person wanted before. */
    fun moveGate(gate: Gate) {
        // A link can start the app before the session has been read. It must survive the sign-in.
        val asked = if (decided) null else current.route.takeIf { it != AppRoute.Home }
        decided = true
        // A link to the set-up, and nothing is left to set up.
        if (gate == Gate.Open) stacks.values.forEach { stack -> stack.removeAll { it.route is AppRoute.Onboarding } }
        if (gate == this.gate && (gate == Gate.Open || gateStack.isNotEmpty())) return
        val wanted = asked?.takeIf { waiting == null } ?: wanted()
        val wasOpen = this.gate == Gate.Open
        this.gate = gate
        sheet = null
        gateStack.clear()
        when (gate) {
            Gate.SignedOut -> gateStack += entry(AppRoute.SignIn())
            Gate.Onboarding -> {
                // The set-up itself is not a place to go to after it.
                waiting = wanted.takeIf { it !is AppRoute.Onboarding }
                gateStack += entry(wanted as? AppRoute.Onboarding ?: AppRoute.Onboarding())
            }
            Gate.Open -> if (!wasOpen) {
                waiting = null
                if (wanted != null) push(wanted)
            }
        }
        if (gate == Gate.SignedOut) {
            // Nothing of the last account stays open.
            waiting = null
            tab = AppTab.Home
            stacks.forEach { (tab, stack) -> stack.setTo(entry(tab.root)) }
            asked?.let(::push)
        }
    }

    fun save(): String = SaveFormat.encodeToString(
        Saved.serializer(),
        Saved(tab, stacks.mapValues { it.value.toList() }, gate, gateStack.toList(), waiting, nextId, decided),
    )

    private fun go(route: AppRoute, presented: Boolean) {
        sheet = null
        if (gate == Gate.Open && decided && route is AppRoute.Onboarding) return go(AppRoute.Home, presented)
        val target = route.tab
        when {
            route.chrome == RouteChrome.Sheet -> sheet = route
            !mayOpen(route) -> {
                waiting = route
                if (gate == Gate.SignedOut && current.route !is AppRoute.SignIn) gateStack += entry(AppRoute.SignIn(route.webPath))
            }
            gate == Gate.Open && route.isTabRoot && target != null -> {
                val stack = stacks.getValue(target)
                if (stack.size > 1 || stack.first().route != route) {
                    // The first entry keeps its id when only its settings are the same.
                    stack.setTo(if (stack.first().route == route) stack.first() else entry(route))
                }
                tab = target
            }
            // A second tap on the same row must not open the screen twice.
            current.route != route -> currentStack() += entry(route, presented)
        }
    }

    private fun mayOpen(route: AppRoute): Boolean = when (gate) {
        Gate.Open -> true
        Gate.SignedOut -> route.worksSignedOut
        Gate.Onboarding -> route is AppRoute.Onboarding || route is AppRoute.Help || route is AppRoute.Contact ||
            route is AppRoute.Legal || route is AppRoute.SettingsDetail && route.section in OPEN_SETTINGS
    }

    private fun wanted(): AppRoute? =
        waiting ?: gateStack.asReversed().firstNotNullOfOrNull { it.route.returnTo }?.let(links::route)

    private fun currentStack(): SnapshotStateList<StackEntry> = if (gate == Gate.Open) stacks.getValue(tab) else gateStack

    private fun backToRoot(tab: AppTab) {
        val stack = stacks.getValue(tab)
        if (stack.size > 1) stack.removeRange(1, stack.size)
    }

    private fun entry(route: AppRoute, presented: Boolean = false) = StackEntry(nextId++, route, presented)

    private fun SnapshotStateList<StackEntry>.setTo(entry: StackEntry) {
        clear()
        add(entry)
    }

    @Serializable
    private data class Saved(
        val tab: AppTab = AppTab.Home,
        val stacks: Map<AppTab, List<StackEntry>> = emptyMap(),
        val gate: Gate = Gate.Open,
        val gateStack: List<StackEntry> = emptyList(),
        val waiting: AppRoute? = null,
        val nextId: Long = 1,
        val decided: Boolean = false,
    )

    private companion object {
        val SaveFormat = Json { ignoreUnknownKeys = true }

        /** `02` section 6.1: open while the set-up is not finished. */
        val OPEN_SETTINGS = setOf(SettingsSection.Connected, SettingsSection.Account, SettingsSection.Membership)

        val AppRoute.returnTo: String?
            get() = when (this) {
                is AppRoute.SignIn -> returnTo
                is AppRoute.SignUp -> returnTo
                else -> null
            }
    }
}
