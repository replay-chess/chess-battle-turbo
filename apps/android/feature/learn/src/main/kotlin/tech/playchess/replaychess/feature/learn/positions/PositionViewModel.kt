package tech.playchess.replaychess.feature.learn.positions

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.PositionDetail
import tech.playchess.replaychess.core.data.model.PositionLegend
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.isReached
import tech.playchess.replaychess.feature.learn.support.viewer

/** What the page of one position decides (docs/native/analysis/09 section 5.4). */
@Immutable
internal data class PositionState(val page: Page<PositionDetail> = Page(), val viewer: Viewer, val now: Long = 0) {
    /** The legend whose moves the person plays. */
    val hero: PositionLegend?
        get() = page.value?.let { if (it.heroSide == Side.WHITE) it.legendRefs.white else it.legendRefs.black }

    /** Null: no button. A living person is never named in a call to action. */
    val playLabel: String?
        get() {
            val position = page.value ?: return null
            if (!viewer.showsPractice || !position.availableFrom.isReached(now)) return null
            if (page.isOffline) return "Connect to Start a Game"
            return viewer.visitor.label(if (hero?.living == true) "Play This Position" else "Play vs Bot", "Play")
        }

    companion object {
        /** "as Topalov · Black": the engine and the member take the places of the two players. */
        fun seat(position: PositionDetail, side: Side): String =
            "as ${LearnText.shortName(if (side == Side.WHITE) position.white else position.black)} · ${side.label}"

        fun title(position: PositionDetail): String =
            position.title?.trim()?.takeIf(String::isNotEmpty) ?: "${position.white} vs ${position.black}"

        fun eyebrow(position: PositionDetail): String = LearnText.event(position.event, position.year, position.round?.let(::round))

        /** The server sends "4" or "Round 4". */
        fun round(round: String): String = round.trim().let { if (it.isNotEmpty() && it.all(Char::isDigit)) "Round $it" else it }

        /** The story, then what the member does. */
        fun blurb(position: PositionDetail): String =
            listOfNotNull(position.blurb?.trim(), "You play ${position.heroSide.label} from here.").filter(String::isNotEmpty).joinToString(" ").curly()
    }
}

/** LN4: one position of a legend's game. */
@HiltViewModel(assistedFactory = PositionViewModel.Factory::class)
internal class PositionViewModel @AssistedInject constructor(
    @Assisted val slug: String,
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    private val clock: ServerClock,
    val analytics: Analytics,
) : ViewModel() {
    private val viewer = session.viewer(viewModelScope)
    private val loader = PageLoader(viewModelScope, api, viewer, status.online) { CatalogApi.position(slug, it) }

    val state: StateFlow<PositionState> =
        combine(loader.state, viewer) { page, who -> PositionState(page, who, clock.nowMillis()) }
            .stateIn(viewModelScope, SharingStarted.Eagerly, PositionState(viewer = viewer.value))

    fun refresh() = loader.refresh()

    @AssistedFactory
    interface Factory {
        fun create(slug: String): PositionViewModel
    }
}
