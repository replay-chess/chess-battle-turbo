package tech.playchess.replaychess.feature.profile.page

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiAuth
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.GamesFilter
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.api.apiGet
import tech.playchess.replaychess.core.data.api.metaAs
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.GamesMeta
import tech.playchess.replaychess.core.data.model.PlayerProfile
import tech.playchess.replaychess.core.data.model.PlayerViewer
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.WebAddress
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.user.PlayerPresence
import tech.playchess.replaychess.feature.profile.lasting

/** Whether a player is online, see `Presence.watch`. */
internal fun interface PresenceSource {
    fun watch(userRef: String, ticket: suspend () -> String?): Flow<PlayerPresence?>
}

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel(assistedFactory = ProfileViewModel.Factory::class)
internal class ProfileViewModel @AssistedInject constructor(
    @Assisted private val who: Who,
    @Assisted pool: TimeClass?,
    private val api: ApiClient,
    private val session: SessionStore,
    private val presence: PresenceSource,
    private val config: AppConfig,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(who: Who, pool: TimeClass?): ProfileViewModel
    }

    private val mutable = MutableStateFlow(ProfileState(who, chosenPool = pool))
    val state: StateFlow<ProfileState> = mutable.asStateFlow()

    /** Only while the screen is looked at. Null: not known, so nothing is shown. */
    val online: StateFlow<PlayerPresence?> = mutable.map { it.watched }.distinctUntilChanged()
        .flatMapLatest { ref -> if (ref == null) flowOf(null) else presence.watch(ref, ::nextTicket) }
        .map { it?.takeIf(PlayerPresence::online) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_MILLIS), null)

    /** The link that others can open. */
    val link: String? get() = state.value.profile?.player?.username?.let { config.siteOrigin + WebAddress.of("@$it") }

    private var tab: ProfileTab? = null
    private var loading: Job? = null
    private var listing: Job? = null
    private var usedTicket: String? = null
    private var failures = 0

    /** Counts the people who looked: an answer for the last one is not for this one. */
    private var person = 0

    init {
        viewModelScope.launch {
            session.state.filter { it != SessionState.Loading }.collect { now ->
                val before = mutable.value
                val isOther = before.me?.user?.ref != now.me?.user?.ref
                val signedIn = now != SessionState.SignedOut
                if (before.signedIn && (!signedIn || before.me != null && isOther)) forget()
                mutable.update { it.copy(me = now.me, signedIn = signedIn) }
                // Signing in changes what the page may show.
                if (loading == null || isOther) load()
            }
        }
    }

    /** Somebody else signed in: nothing of the last person stays. */
    private fun forget() {
        person++
        loading?.cancel()
        loading = null
        listing?.cancel()
        usedTicket = null
        failures = 0
        mutable.update { ProfileState(who, chosenPool = it.chosenPool) }
    }

    // The page

    /** The screen came back: something may have changed behind it, such as the name or the picture. */
    fun onShown() {
        if (loading?.isActive == false) load()
    }

    fun retry() {
        mutable.update { it.copy(page = Page.Loading) }
        load()
    }

    /** Returns when the page is new. */
    suspend fun refresh() = load(fresh = true).join()

    private fun load(fresh: Boolean = false): Job {
        loading?.cancel()
        return viewModelScope.launch {
            try {
                if (who == Who.Me && mutable.value.profile == null) api.cached(ProfileApi.overview())?.let { show(it.data) }
                // Asked together, and shown together: the page must not show for a moment what this person may not see.
                val early = (who as? Who.Named)?.takeIf { mutable.value.signedIn }?.let { async { viewer(it.username) } }
                val profile = api.send(request()).data
                val name = profile.player.username
                val viewer = if ((who as? Who.Named)?.username.equals(name, ignoreCase = true)) early?.await() else viewer(name)
                show(profile, viewer)
                if (fresh) startOver()
            } catch (e: ApiException) {
                val isMissing = e.error.code == ApiErrorCode.NOT_FOUND || e.error.code == ApiErrorCode.GONE
                mutable.update {
                    when {
                        isMissing -> it.copy(page = Page.Missing)
                        it.profile == null -> it.copy(page = Page.Failed(e.error, ++failures))
                        else -> it
                    }
                }
            }
        }.also { loading = it }
    }

    private fun request(): ApiRequest<PlayerProfile> = when (who) {
        Who.Me -> ProfileApi.overview()
        is Who.Named -> PlayersApi.profile(who.username)
        is Who.ByRef -> apiGet(WebAddress.of("api", "profile", who.ref), auth = ApiAuth.None)
    }

    private fun show(profile: PlayerProfile, viewer: PlayerViewer? = null) {
        mutable.update { now ->
            val history = profile.overview?.ratingHistory
            now.copy(
                page = Page.Loaded(profile),
                viewer = viewer ?: now.viewer,
                ratings = if (history == null) now.ratings else now.ratings + (history.pool to Part.Loaded(history)),
            )
        }
        tab?.let(::open)
    }

    /** After a pull: what is not on the page any more loads again when its tab opens. */
    private fun startOver() {
        mutable.update { now ->
            val shown = now.profile?.overview?.ratingHistory?.pool
            now.copy(ratings = now.ratings.filterKeys { it == shown }, stats = emptyMap(), milestones = null)
        }
        if (mutable.value.games.rows != null) list(mutable.value.games.outcome)
        tab?.let(::open)
    }

    /** What this person may see and do here. Null: nobody is signed in, or there is no answer, so no button that might not work. */
    private suspend fun viewer(username: String): PlayerViewer? {
        if (who == Who.Me || !mutable.value.signedIn) return null
        return try {
            api.send(PlayersApi.viewer(username)).data
        } catch (_: ApiException) {
            null
        }
    }

    private suspend fun loadViewer() {
        val fresh = viewer(mutable.value.profile?.player?.username ?: return) ?: return
        mutable.update { it.copy(viewer = fresh) }
    }

    /** The first one came with the page; later ones have to be asked for. */
    private suspend fun nextTicket(): String? {
        val known = mutable.value.viewer?.presenceTicket
        if (known != null && known != usedTicket) return known.also { usedTicket = it }
        loadViewer()
        return mutable.value.viewer?.presenceTicket?.also { usedTicket = it }
    }

    // The tabs

    /** The person looks at [next]: loads what it needs. */
    fun open(next: ProfileTab) {
        tab = next
        if (mutable.value.profile == null) return
        when (next) {
            ProfileTab.Overview -> loadRating(mutable.value.pool)
            ProfileTab.Games -> if (mutable.value.games.let { it.rows == null && !it.loading && !it.failed }) list(Outcome.All)
            ProfileTab.Stats -> loadStats(mutable.value.pool)
            ProfileTab.Milestones -> loadMilestones()
        }
    }

    fun choosePool(pool: TimeClass) {
        mutable.update { it.copy(chosenPool = pool) }
        tab?.let(::open)
    }

    private fun loadRating(pool: TimeClass) {
        val username = mutable.value.profile?.player?.username ?: return
        loadPart(
            if (who == Who.Me) ProfileApi.ratingHistory(pool) else PlayersApi.ratingHistory(username, pool),
            { it.ratings[pool] },
            { now, part -> now.copy(ratings = now.ratings + (pool to part)) },
        )
    }

    private fun loadStats(pool: TimeClass) {
        val username = mutable.value.profile?.player?.username ?: return
        loadPart(
            if (who == Who.Me) ProfileApi.stats(pool) else PlayersApi.stats(username, pool),
            { it.stats[pool] },
            { now, part -> now.copy(stats = now.stats + (pool to part)) },
        )
    }

    private fun loadMilestones() {
        val username = mutable.value.profile?.player?.username ?: return
        loadPart(
            if (who == Who.Me) ProfileApi.milestones() else PlayersApi.milestones(username),
            { it.milestones },
            { now, part -> now.copy(milestones = part) },
        )
    }

    private fun <T> loadPart(request: ApiRequest<T>, get: (ProfileState) -> Part<T>?, set: (ProfileState, Part<T>) -> ProfileState) {
        val now = get(mutable.value)
        if (now is Part.Loaded || now == Part.Loading) return
        mutable.update { set(it, Part.Loading) }
        val asked = person
        viewModelScope.launch {
            val part = try {
                Part.Loaded(api.send(request).data)
            } catch (_: ApiException) {
                Part.Failed
            }
            if (asked == person) mutable.update { set(it, part) }
        }
    }

    // Games

    fun list(outcome: Outcome) {
        listing?.cancel()
        mutable.update { it.copy(games = GamesList(outcome, loading = true)) }
        page(null)
    }

    fun moreGames() {
        val games = mutable.value.games
        if (games.loading || games.cursor == null) return
        mutable.update { it.copy(games = games.copy(loading = true, failed = false)) }
        page(games.cursor)
    }

    private fun page(cursor: String?) {
        listing = viewModelScope.launch {
            val answer = try {
                api.send(gamesRequest(cursor))
            } catch (_: ApiException) {
                return@launch mutable.update { it.copy(games = it.games.copy(loading = false, failed = true)) }
            }
            mutable.update { now ->
                val old = if (cursor == null) emptyList() else now.games.rows.orEmpty()
                val rows = (old + answer.data).distinctBy(GameRow::ref)
                val total = answer.total ?: answer.metaAs<GamesMeta>()?.filteredTotal ?: now.games.total
                now.copy(games = now.games.copy(rows = rows, total = total, cursor = answer.nextCursor, loading = false))
            }
        }
    }

    /** The archive has the imported games too. Without a membership the page shows the public list. */
    private fun gamesRequest(cursor: String?): ApiRequest<List<GameRow>> {
        val now = mutable.value
        val result = now.games.outcome.result
        if (now.isOwn && now.isMember) {
            return GamesApi.mine(GamesFilter(results = setOfNotNull(result)), cursor)
        }
        return PlayersApi.games(now.profile?.player?.username.orEmpty(), result, cursor = cursor)
    }

    // Blocking

    /**
     * The page changes at once and goes back when the server refuses. [then] gets whether it worked. "Undo" stands on the screen
     * for longer than the page, so this works without it too.
     */
    fun block(blocked: Boolean, then: (Boolean) -> Unit) {
        val username = mutable.value.profile?.player?.username ?: return
        if (mutable.value.blocking) return
        val before = mutable.value.viewer
        mutable.update { it.copy(blocking = true, viewer = it.viewer?.copy(blocked = blocked)) }
        app.lasting().launch {
            val worked = try {
                if (blocked) api.send(PlayersApi.block(username)) else api.send(PlayersApi.unblock(username))
                true
            } catch (_: ApiException) {
                false
            }
            mutable.update { it.copy(blocking = false, viewer = if (worked) it.viewer else before) }
            then(worked)
            if (worked) loadViewer()
        }
    }

    private companion object {
        const val STOP_MILLIS = 5_000L
    }
}
