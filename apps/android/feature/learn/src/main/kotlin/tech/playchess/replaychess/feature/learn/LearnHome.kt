package tech.playchess.replaychess.feature.learn

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.feature.learn.guides.LegendsGuideSection
import tech.playchess.replaychess.feature.learn.guides.OpeningsGuideSection
import tech.playchess.replaychess.feature.learn.legends.LegendsSection
import tech.playchess.replaychess.feature.learn.openings.OpeningsSection
import tech.playchess.replaychess.feature.learn.positions.PositionsSection
import tech.playchess.replaychess.feature.learn.support.SearchButton

/** The sections of the Learn tab. */
internal enum class LearnTab(val title: String) {
    Legends("Legends"),
    Positions("Positions"),
    Openings("Openings"),
    LegendsGuide("Guide: learning from legends"),
    OpeningsGuide("Guide: openings"),
    ;

    companion object {
        fun of(section: LearnSection): LearnTab = when (section) {
            is LearnSection.Legends -> Legends
            is LearnSection.Positions -> Positions
            is LearnSection.Openings -> Openings
            LearnSection.LegendsGuide -> LegendsGuide
            LearnSection.OpeningsGuide -> OpeningsGuide
        }
    }
}

/**
 * The root of the Learn tab: a row of sections under the brand bar (docs/native/analysis/09 section 5.0). A section keeps its
 * place and its search while another one shows.
 */
@Composable
internal fun LearnHome(start: LearnSection) {
    val navigator = LocalNavigator.current
    var tab by rememberSaveable { mutableStateOf(LearnTab.of(start)) }
    // Somebody asked for this section again, from a link or a button, while another one shows.
    val asked = navigator.timesReopened(AppTab.Learn)
    var seen by rememberSaveable { mutableIntStateOf(asked) }
    if (seen != asked) {
        seen = asked
        tab = LearnTab.of(start)
    }
    RcTopBarContent(actions = { SearchButton { navigator.push(AppRoute.Search()) } })
    Column(Modifier.fillMaxSize()) {
        RcTabs(LearnTab.entries.map { RcOption(it, it.title) }, tab, { tab = it }, Modifier.fillMaxWidth())
        val places = rememberSaveableStateHolder()
        Box(Modifier.weight(1f)) {
            places.SaveableStateProvider(tab) {
                when (tab) {
                    LearnTab.Legends -> LegendsSection(start as? LearnSection.Legends ?: LearnSection.Legends()) { tab = LearnTab.Positions }
                    LearnTab.Positions ->
                        PositionsSection(start as? LearnSection.Positions ?: LearnSection.Positions()) { tab = LearnTab.Legends }
                    LearnTab.Openings -> OpeningsSection(start as? LearnSection.Openings ?: LearnSection.Openings()) { tab = LearnTab.Legends }
                    LearnTab.LegendsGuide -> LegendsGuideSection { tab = LearnTab.Legends }
                    LearnTab.OpeningsGuide -> OpeningsGuideSection { tab = LearnTab.Openings }
                }
            }
        }
    }
}
