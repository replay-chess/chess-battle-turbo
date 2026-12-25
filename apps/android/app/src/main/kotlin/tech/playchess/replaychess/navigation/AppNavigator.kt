package tech.playchess.replaychess.navigation

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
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
import tech.playchess.replaychess.core.data.route.NotificationEntry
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
        val entries = state.stacks[tab].orEmpty().takeWhile { it.route.mayComeBack }.ifEmpty { listOf(entry(tab.root)) }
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
    var decided: Boolean by mutableStateOf(state.decided)
        private set

    /** Where to go when the gate opens. */
    private var waiting: AppRoute? by mutableStateOf(state.waiting)

    override val routeAfterSignIn: AppRoute?
        get() = if (gate == Gate.SignedOut) wanted() ?: placeRoute else null

    private var place: Place? by mutableStateOf(state.place)

    /** The screen that comes back when the same person signs in again. Null: none, or only Home. */
    val placeRoute: AppRoute?
        get() = place?.let { it.stacks[it.tab]?.lastOrNull()?.route }?.takeIf { it != AppRoute.Home }

    /** How often each tab was tapped while its first screen was open. */
    private val reselected = mutableStateMapOf<AppTab, Int>()

    private val reopened = mutableStateMapOf<AppTab, Int>()

    private val outside = Channel<LinkTarget>(Channel.BUFFERED)

    /** Links that the activity must open in another app. */
    val outsideLinks: Flow<LinkTarget> = outside.receiveAsFlow()

    private val asking = Channel<AppRoute.NotificationPrompt>(Channel.CONFLATED)

    /** A screen thinks that this is a good moment for the question about notifications. [ask] shows it. */
    val questions: Flow<AppRoute.NotificationPrompt> = asking.receiveAsFlow()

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

    override fun present(route: AppRoute) = go(route, presented = true)

    override fun replace(route: AppRoute) {
        sheet = null
        val stack = currentStack()
        if (stack.size <= 1 || route.isTabRoot || !mayOpen(route)) return push(route)
        // The screen below is the one that is wanted: a second copy would make Back seem to do nothing.
        if (stack[stack.lastIndex - 1].route == route) return pop()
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
        when {
            this.tab != tab -> this.tab = tab
            stacks.getValue(tab).size > 1 -> backToRoot(tab)
            else -> reselected[tab] = reselects(tab) + 1
        }
    }

    fun reselects(tab: AppTab?): Int = reselected[tab] ?: 0

    override fun timesReopened(tab: AppTab): Int = reopened[tab] ?: 0

    override fun showPaywall(reason: PaywallReason) =
        present(AppRoute.Paywall(reason, returnTo = current.route.webPath))

    override fun open(link: String): Boolean {
        when (val target = links.parse(link)) {
            null -> return false
            is LinkTarget.Screen -> push(target.route)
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

    /** Shows the question of [questions]. False: something else has come up in the meantime. */
    fun ask(question: AppRoute.NotificationPrompt): Boolean {
        val isFree = gate == Gate.Open && sheet == null && !showsGame
        if (isFree) sheet = question
        return isFree
    }

    /**
     * A link from outside the app: a web link, or one of our own scheme. It selects the tab the screen belongs to, so that Back
     * leads to a place that makes sense. A web page of ours without a screen goes to the browser, where it belongs; a link of
     * our scheme is meant for the app only, so there it leads nowhere. Another site is never opened.
     */
    fun openFromOutside(link: String) {
        when (val target = links.parse(link)) {
            is LinkTarget.Screen -> show(target.route)
            is LinkTarget.SitePage ->
                if (link.startsWith("http")) outside.trySend(target) else show(AppRoute.NotFound(link.substringAfter("://")))
            else -> show(AppRoute.Home)
        }
    }

    /** The link of a push message. One that this version does not know opens Home. */
    fun openFromPush(link: String) = show(links.route(link)?.takeIf { it !is AppRoute.NotFound } ?: AppRoute.Home)

    /** Opens [route] in the tab it belongs to. */
    fun show(route: AppRoute) {
        sheet = null
        val home = route.tab
        if (gate == Gate.Open && home != null) {
            backToRoot(home)
            tab = home
        }
        push(route)
    }

    /** The session is over and nobody asked for it: [userRef] gets this place back after signing in again. */
    fun keepPlace(userRef: String?) {
        if (gate != Gate.Open || userRef == null) return
        val kept = stacks.mapValues { (_, stack) -> stack.takeWhile { it.route.mayComeBack && it.route.webPath != null } }
        place = Place(userRef, tab, kept)
    }

    fun forgetPlace() {
        place = null
    }

    /**
     * Called when the session changes. Opening the gate continues with what the person wanted before.
     *
     * @param userRef who is signed in, when the gate opens
     */
    fun moveGate(gate: Gate, userRef: String? = null) {
        // A link can start the app before the session has been read. It must survive the sign-in.
        val asked = if (decided) null else current.route.takeIf { it != AppRoute.Home }
        decided = true
        if (gate == this.gate && (gate == Gate.Open || gateStack.isNotEmpty())) return
        val wanted = asked?.takeIf { waiting == null } ?: wanted()
        val wasOpen = this.gate == Gate.Open
        this.gate = gate
        sheet = null
        gateStack.clear()
        when (gate) {
            Gate.SignedOut -> gateStack += entry(AppRoute.SignIn())
            Gate.Onboarding -> {
                waiting = wanted
                gateStack += entry(AppRoute.Onboarding())
            }
            Gate.Open -> if (!wasOpen) {
                waiting = null
                place?.takeIf { it.userRef == userRef }?.let { kept ->
                    stacks.forEach { (tab, stack) -> kept.stacks[tab]?.takeIf { it.isNotEmpty() }?.let { stack.setTo(it) } }
                    tab = kept.tab
                }
                place = null
                if (wanted != null) show(wanted)
            }
        }
        if (gate == Gate.SignedOut) {
            // Nothing of the last account stays open.
            waiting = null
            tab = AppTab.Home
            stacks.forEach { (tab, stack) -> stack.setTo(listOf(entry(tab.root))) }
            asked?.let(::push)
        }
    }

    fun save(): String = SaveFormat.encodeToString(
        Saved.serializer(),
        Saved(tab, stacks.mapValues { it.value.toList() }, gate, gateStack.toList(), waiting, nextId, decided, place),
    )

    private fun go(route: AppRoute, presented: Boolean) {
        if (route is AppRoute.NotificationPrompt && route.entry != NotificationEntry.Settings) {
            asking.trySend(route)
            return
        }
        sheet = null
        val target = route.tab
        when {
            route.chrome == RouteChrome.Sheet -> sheet = route
            !mayOpen(route) -> {
                waiting = route
                if (gate == Gate.SignedOut && current.route !is AppRoute.SignIn) gateStack += entry(AppRoute.SignIn(route.webPath))
            }
            gate == Gate.Open && route.isTabRoot && target != null -> {
                val stack = stacks.getValue(target)
                if (stack.first().route == route) reopened[target] = timesReopened(target) + 1
                if (stack.size > 1 || stack.first().route != route) {
                    // The first entry keeps its id when only its settings are the same.
                    stack.setTo(listOf(if (stack.first().route == route) stack.first() else entry(route)))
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
            route is AppRoute.Legal || route is AppRoute.NotFound || route is AppRoute.SettingsDetail && route.section in OPEN_SETTINGS
    }

    private fun wanted(): AppRoute? =
        waiting ?: gateStack.asReversed().firstNotNullOfOrNull { it.route.returnTo }?.let(links::route)

    private fun currentStack(): SnapshotStateList<StackEntry> = if (gate == Gate.Open) stacks.getValue(tab) else gateStack

    private fun backToRoot(tab: AppTab) {
        val stack = stacks.getValue(tab)
        if (stack.size > 1) stack.removeRange(1, stack.size)
    }

    private fun entry(route: AppRoute, presented: Boolean = false) = StackEntry(nextId++, route, presented)

    private fun SnapshotStateList<StackEntry>.setTo(entries: List<StackEntry>) {
        clear()
        addAll(entries)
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
        val place: Place? = null,
    )

    /** Where somebody was when the session ended by itself. */
    @Serializable
    private data class Place(val userRef: String, val tab: AppTab, val stacks: Map<AppTab, List<StackEntry>>)

    private companion object {
        val SaveFormat = Json { ignoreUnknownKeys = true }

        /** `02` section 6.1: open while the set-up is not finished. */
        val OPEN_SETTINGS = setOf(SettingsSection.Connected, SettingsSection.Account, SettingsSection.Membership)

        /** A search for an opponent does not start again by itself, and a dead link is not worth a second look. */
        val AppRoute.mayComeBack: Boolean get() = this !is AppRoute.Queue && this !is AppRoute.NotFound

        val AppRoute.returnTo: String?
            get() = when (this) {
                is AppRoute.SignIn -> returnTo
                is AppRoute.SignUp -> returnTo
                else -> null
            }
    }
}
