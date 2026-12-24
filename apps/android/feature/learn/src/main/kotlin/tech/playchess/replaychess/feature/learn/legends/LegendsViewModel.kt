package tech.playchess.replaychess.feature.learn.legends

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.snapshotFlow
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
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.model.LegendCard
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEra
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.viewer

/** Search, filter and what the list shows (docs/native/analysis/09 section 5.1). */
@Immutable
internal data class LegendsState(
    val page: Page<List<LegendCard>> = Page(),
    val viewer: Viewer,
    val query: String = "",
    val era: EraKey? = null,
) {
    val legends: List<LegendCard> get() = page.value.orEmpty()

    /** The eras that have a legend, in the order of time. */
    val eras: List<EraKey> = LearnText.eras.filter { era -> legends.any { it.eraKey == era } }

    val shown: List<LegendCard> =
        legends.filter { (era == null || it.eraKey == era) && LearnText.matches(it.name, query) }

    val noMatchTitle: String
        get() = if (query.isBlank()) "No legend in this era yet" else "No legend matches “${query.trim()}”"
}

/** LN1: all legends. */
@HiltViewModel(assistedFactory = LegendsViewModel.Factory::class)
internal class LegendsViewModel @AssistedInject constructor(
    @Assisted start: LearnSection.Legends,
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    private val analytics: Analytics,
) : ViewModel() {
    private val viewer = session.viewer(viewModelScope)
    private val loader = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.legends(it) }
    private val era = MutableStateFlow(start.era?.let { chosen -> EraKey.entries.first { it.key == chosen.key } })

    val query = TextFieldState(start.query.orEmpty())

    val state: StateFlow<LegendsState> =
        combine(loader.state, viewer, snapshotFlow { query.text.toString() }, era, ::LegendsState)
            .stateIn(viewModelScope, SharingStarted.Eagerly, LegendsState(viewer = viewer.value, era = era.value))

    init {
        analytics.track("legend_catalogue_viewed")
    }

    fun refresh() = loader.refresh()

    fun pick(chosen: EraKey?) {
        era.value = chosen
        analytics.track("legends_filtered", mapOf("era" to chosen?.key))
    }

    fun clear() {
        query.clearText()
        era.value = null
    }

    fun searched() = analytics.track("legends_searched", mapOf("results" to state.value.shown.size))

    @AssistedFactory
    interface Factory {
        fun create(start: LearnSection.Legends): LegendsViewModel
    }
}
