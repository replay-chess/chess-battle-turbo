package tech.playchess.replaychess.feature.learn.positions

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.PositionCard
import tech.playchess.replaychess.core.data.model.PositionsMeta
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.isReached
import tech.playchess.replaychess.feature.learn.support.viewer

/** The positions to play: what shows, what is chosen (docs/native/analysis/09 section 5.3). */
@Immutable
internal data class PositionsState(
    val page: Page<List<PositionCard>> = Page(),
    val viewer: Viewer,
    val themes: Set<String> = emptySet(),
    /** What the person tapped last. */
    val chosen: String? = null,
    /** Some positions open on a day. */
    val now: Long,
) {
    data class Theme(val key: String, val count: Int)

    /** Everything that can be played at this time. */
    val available: List<PositionCard> = page.value.orEmpty().filter { it.availableFrom.isReached(now) }

    val shown: List<PositionCard> = available.filter { position -> themes.isEmpty() || position.themes.any(themes::contains) }

    /** The person's choice while it is in the list, else the first. */
    val selected: PositionCard? = shown.firstOrNull { it.slug == chosen } ?: shown.firstOrNull()

    /** The themes of the set, the most common first. */
    val chips: List<Theme> = available.flatMap { it.themes.distinct() }.groupingBy { it }.eachCount()
        .map { Theme(it.key, it.value) }
        .sortedWith(compareByDescending(Theme::count).thenBy(Theme::key))

    /** "Tal positions arrive in January." */
    val hint: String?
        get() = page.meta?.let { meta -> runCatching { RcJson.decodeFromJsonElement(PositionsMeta.serializer(), meta).hint }.getOrNull() }
            ?.trim()?.takeIf(String::isNotEmpty)

    val filterLabel: String get() = if (themes.isEmpty()) "Filter" else "Filter · ${themes.size}"

    /** Null: no button, practice is switched off for this member. */
    val playLabel: String?
        get() = when {
            !viewer.showsPractice -> null
            page.isOffline -> "Connect to Start a Game"
            else -> viewer.visitor.label("Play vs Bot", "Play")
        }
}

/** LN3: the positions to play against the engine. */
@HiltViewModel(assistedFactory = PositionsViewModel.Factory::class)
internal class PositionsViewModel @AssistedInject constructor(
    @Assisted start: LearnSection.Positions,
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    private val clock: ServerClock,
    private val haptics: Haptics,
    val analytics: Analytics,
) : ViewModel() {
    private val viewer = session.viewer(viewModelScope)
    private val loader = PageLoader(viewModelScope, api, viewer, status.online) {
        CatalogApi.positions(COLLECTION, limit = MOST, version = it)
    }
    private val themes = MutableStateFlow(start.themes.toSet())
    private val chosen = MutableStateFlow(start.selected)

    val state: StateFlow<PositionsState> = combine(loader.state, viewer, themes, chosen) { page, who, themes, chosen ->
        PositionsState(page, who, themes, chosen, clock.nowMillis())
    }.stateIn(viewModelScope, SharingStarted.Eagerly, PositionsState(viewer = viewer.value, now = clock.nowMillis()))

    fun refresh() = loader.refresh()

    fun choose(position: String) {
        haptics.perform(HapticCue.ValueStep)
        analytics.track("legend_position_selected", mapOf("position" to position))
        chosen.value = position
    }

    fun toggle(theme: String) = themes.update { if (theme in it) it - theme else it + theme }

    fun clearThemes() {
        themes.value = emptySet()
    }

    @AssistedFactory
    interface Factory {
        fun create(start: LearnSection.Positions): PositionsViewModel
    }

    private companion object {
        const val COLLECTION = "legend-practice"

        /** The whole set. The server gives at most this many. */
        const val MOST = 50
    }
}
