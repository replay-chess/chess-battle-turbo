package tech.playchess.replaychess.feature.learn.guides

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.model.OpeningDetail
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.drill.DrillOrigin
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.LearnButtons
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.PageLoader
import tech.playchess.replaychess.feature.learn.support.learnRow
import tech.playchess.replaychess.feature.learn.support.viewer
import javax.inject.Inject

/**
 * The guide about openings. The text of parts 1, 3 and 4 is the website's, word for word
 * (`apps/web/app/(marketing)/(learn)/learn/openings/page.tsx`).
 */
internal object OpeningsGuide {
    /** The line of the drill in part 2. */
    const val DRILL = "italian-game"
    const val DRILL_PART = 2

    sealed interface Block {
        data class Heading(val text: String) : Block

        data class Text(val text: String) : Block
    }

    data class Part(val number: Int, val title: String, val blocks: List<Block>)

    val parts = listOf(
        Part(
            1,
            "Why openings matter less than you think",
            listOf(
                Block.Text(
                    "An opening is successful when it gives you a playable middlegame you understand. Memorization helps only " +
                        "after you can explain what each move develops, protects, attacks, or prepares.",
                ),
                Block.Heading("Connect moves to pawn structures"),
                Block.Text(
                    "Opening names are labels; pawn structures are plans. An isolated queen’s pawn can provide activity and open " +
                        "files but may become a target after pieces are exchanged. A Carlsbad structure suggests minority attacks " +
                        "on one wing and central or kingside play on the other. A locked center gives both players time to prepare " +
                        "pawn breaks, so the direction of each chain matters.",
                ),
                Block.Text(
                    "When studying a line, record the usual pawn breaks, the best and worst pieces, and which exchange helps each " +
                        "side. Those notes remain useful across many move orders. The Morphy–Anderssen King’s Gambit shows how a " +
                        "kingside pawn chain can become either an attacking asset or a tactical target.",
                ),
            ),
        ),
        Part(DRILL_PART, "Drill: the Italian Game", emptyList()),
        Part(
            3,
            "Three principles: centre, development, king safety",
            listOf(
                Block.Heading("Start with the position’s needs"),
                Block.Text(
                    "The opening is a race to make your pieces useful without creating weaknesses that follow you into the " +
                        "middlegame. Central influence gives pieces routes, development increases the number of pieces " +
                        "participating in the game, and king safety lets you open the position without losing to a forcing attack.",
                ),
                Block.Text(
                    "These ideas are more durable than any single move order. When an opponent varies early, ask which principle " +
                        "changed. Did they neglect the center, move the same piece twice, delay castling, or offer a pawn to gain " +
                        "time? That question gives you a practical response even when you have left your preparation.",
                ),
            ),
        ),
        Part(
            4,
            "When to leave theory",
            listOf(
                Block.Heading("Build a compact opening file"),
                Block.Text(
                    "Choose one dependable setup against each major first move. Keep the file small enough to review: a main line, " +
                        "the opponent’s most common alternatives, one model game, and a short list of tactical warnings. Add moves " +
                        "only when a real game shows that you need them.",
                ),
                Block.Text(
                    "After every game, find the first moment you no longer knew the plan. Do not automatically blame the first move " +
                        "that differed from a database. The useful correction may be a development decision, a missed pawn break, " +
                        "or an exchange that changed the structure.",
                ),
                Block.Text(
                    "For a practical baseline, read the five opening principles and the moments when they can be broken. Then test " +
                        "the ideas from a playable position instead of reciting moves from the starting board.",
                ),
            ),
        ),
    )
}

/** LN10: the guide about openings. */
@HiltViewModel
internal class OpeningsGuideViewModel @Inject constructor(
    api: ApiClient,
    session: SessionStore,
    status: SystemStatus,
    val analytics: Analytics,
) : ViewModel() {
    private val loader = PageLoader(viewModelScope, api, session.viewer(viewModelScope), status.online) {
        CatalogApi.opening(OpeningsGuide.DRILL, it)
    }
    val opening: StateFlow<Page<OpeningDetail>> = loader.state

    init {
        analytics.track("guide_viewed", mapOf("guide" to "openings"))
    }

    fun refresh() = loader.refresh()
}

/** What can be done in the guide about openings. */
internal class OpeningsGuideActions(
    val refresh: () -> Unit = {},
    val drill: () -> Unit = {},
    val study: () -> Unit = {},
    val openOpenings: () -> Unit = {},
)

@Composable
internal fun OpeningsGuideSection(openOpenings: () -> Unit) {
    val model = hiltViewModel<OpeningsGuideViewModel>()
    val opening by model.opening.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    fun clicked(target: String) = model.analytics.track("guide_cta_clicked", mapOf("guide" to "openings", "target" to target))
    OpeningsGuidePage(
        opening,
        OpeningsGuideActions(
            refresh = model::refresh,
            drill = {
                clicked("drill")
                DrillOrigin.opening = null
                navigator.push(AppRoute.OpeningDrill(OpeningsGuide.DRILL))
            },
            study = { navigator.push(AppRoute.Opening(OpeningsGuide.DRILL)) },
            openOpenings = {
                clicked("catalogue")
                openOpenings()
            },
        ),
    )
}

@Composable
internal fun OpeningsGuidePage(opening: Page<OpeningDetail>, actions: OpeningsGuideActions) {
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    /** Where each part begins. */
    val places = remember { mutableStateMapOf<Int, Int>() }
    LearnPage(isRefreshing = opening.isRefreshing, onRefresh = actions.refresh) {
        LearnColumn(state = scroll) {
            Centred(640.dp + RcSpacing.screenMargin * 2) {
                Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s32)) {
                    if (opening.isUnreachable) OfflineNote(actions.refresh)
                    RcPageHeader("Learn plans, not move lists", overline = "Guide · Openings", padding = PaddingValues())
                    Contents { part -> places[part]?.let { scope.launch { scroll.animateScrollTo(it) } } }
                    OpeningsGuide.parts.forEach { part ->
                        Part(part, opening, actions, Modifier.onPlaced { places[part.number] = it.positionInParent().y.toInt() })
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
                        RcButton(
                            "Browse the Openings Catalogue",
                            actions.openOpenings,
                            Modifier.fillMaxWidth().testTag("guide-openings"),
                            size = RcButtonSize.Large,
                        )
                        RcText("Written by Rohit Pandit", RcTextRole.Caption, color = RcTheme.colors.textSoft)
                    }
                }
            }
        }
    }
}

@Composable
private fun Contents(onOpen: (Int) -> Unit) = RcCard(padding = 0.dp) {
    RcCardHeader("In this guide")
    OpeningsGuide.parts.forEachIndexed { index, part ->
        if (index > 0) RcDivider()
        Row(
            Modifier
                .fillMaxWidth()
                .learnRow { onOpen(part.number) }
                .heightIn(min = RcSize.touchTarget)
                .padding(horizontal = RcSpacing.cardPadding, vertical = RcSpacing.s12),
            Arrangement.spacedBy(RcSpacing.s12),
            Alignment.CenterVertically,
        ) {
            RcText("${part.number}", RcTextRole.Rating, color = RcTheme.colors.textSoft)
            RcText(part.title, RcTextRole.ButtonSecondary, Modifier.weight(1f))
        }
    }
}

@Composable
private fun Part(part: OpeningsGuide.Part, opening: Page<OpeningDetail>, actions: OpeningsGuideActions, modifier: Modifier) {
    Column(modifier, Arrangement.spacedBy(RcSpacing.s12)) {
        RcDivider()
        RcOverline("Part ${part.number}", Modifier.padding(top = RcSpacing.s4), heading = false)
        RcText(part.title, RcTextRole.SectionSerif, Modifier.semantics { heading() })
        if (part.number == OpeningsGuide.DRILL_PART) Drill(opening, actions)
        part.blocks.forEach { block ->
            when (block) {
                is OpeningsGuide.Block.Heading -> RcOverline(block.text, Modifier.padding(top = RcSpacing.s4))
                is OpeningsGuide.Block.Text -> RcText(block.text, RcTextRole.Body)
            }
        }
    }
}

@Composable
private fun Drill(page: Page<OpeningDetail>, actions: OpeningsGuideActions) {
    RcText("Play White’s moves from memory. Black replies by itself. A wrong move slides back.", RcTextRole.Body)
    val opening = page.value
    if (opening != null) {
        RcBoardPicture(
            BoardModel(opening.fen, opening.userColor),
            "${opening.name}, after ${opening.line}",
            Modifier.widthIn(max = 420.dp).fillMaxWidth(),
        )
        RcText(opening.line, RcTextRole.Rating, color = RcTheme.colors.textSoft)
    } else if (page.error == null) {
        RcSkeletonRegion { RcSkeletonBoard(Modifier.widthIn(max = 420.dp)) }
    }
    LearnButtons(
        equal = true,
        second = { RcButton("Study the Ideas", actions.study, it, RcButtonVariant.Secondary, RcButtonSize.Large) },
    ) {
        RcButton("Drill the Italian", actions.drill, it.testTag("guide-drill"), size = RcButtonSize.Large)
    }
}
