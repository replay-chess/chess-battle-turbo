package tech.playchess.replaychess.feature.play.hub

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSubNav
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.play.support.ButtonNote
import tech.playchess.replaychess.feature.play.support.CenteredState
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.PanelFooter
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.isLargeText
import tech.playchess.replaychess.feature.play.support.isWide
import tech.playchess.replaychess.feature.play.support.ownPlayer
import tech.playchess.replaychess.feature.play.support.panelWidth
import tech.playchess.replaychess.feature.play.support.poolLabel
import tech.playchess.replaychess.feature.play.support.secondsLeft
import tech.playchess.replaychess.feature.play.support.sentence

@Composable
internal fun PlayHubScreen(setup: PlaySetup) {
    val model = hiltViewModel<PlayHubModel, PlayHubModel.Factory> { it.create(setup) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    LifecycleStartEffect(model) {
        model.load()
        onStopOrDispose {}
    }
    if (state.facts.liveGame != null) {
        val owner = LocalLifecycleOwner.current
        LaunchedEffect(model, owner) { owner.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.recheckLiveGame() } }
    }
    PlayHubContent(state, model)
}

@Composable
internal fun PlayHubContent(state: HubState, model: PlayHubModel) {
    when (val phase = state.facts.phase) {
        HubPhase.Loading -> HubSkeleton()
        is HubPhase.Failed -> HubFailed(phase.error, model::retry)
        HubPhase.Ready -> BoxWithConstraints(Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
            val size = DpSize(maxWidth, maxHeight)
            when {
                size.isWide -> WideHub(state, model, size)
                else -> StackedHub(state, model, isTall = size.width >= 600.dp && size.height >= 700.dp)
            }
        }
    }
}

@Composable
private fun HubFailed(error: ApiError, onRetry: () -> Unit) {
    val offline = error.isConnectionProblem
    CenteredState {
        RcErrorState(
            title = if (offline) "You’re Offline" else "The Play Hub Didn’t Load",
            body = if (offline) "Connect to the internet to start a game." else "Something went wrong on our side. Try again.",
            art = if (offline) RcArt.Offline else RcArt.Error500,
            icon = if (offline) RcIcon.Offline else RcIcon.StatusWarn,
            action = RcAction("Try Again", onClick = onRetry),
        )
    }
}

/** A phone, and an upright tablet ([isTall]) with a preview above the choices. */
@Composable
private fun StackedHub(state: HubState, model: PlayHubModel, isTall: Boolean) {
    val large = isLargeText()
    Column(Modifier.fillMaxSize()) {
        if (state.facts.hasTournaments) HubSections(model::openTournaments)
        if (isTall && !large) {
            HubPreviewCard(state)
        } else if (!large) {
            HubOpponentStrip(state)
        }
        HubScroll(state, model, Modifier.weight(1f), showsOpponent = large, showsCard = !isTall || large)
        if (state.gate == null) {
            RcBottomActions(insets = false, maxWidth = CHOICES_MAX) { HubButton(state, model, showsNote = isTall) }
        }
    }
}

/** The board beside the choices: a tablet or a phone on its side. */
@Composable
private fun WideHub(state: HubState, model: PlayHubModel, size: DpSize) {
    val gap = if (size.height < RcSize.compactStageHeight) RcSpacing.s8 else RcSpacing.s16
    Row(Modifier.fillMaxSize().padding(gap), Arrangement.spacedBy(gap)) {
        HubBoardColumn(state, Modifier.weight(1f).fillMaxHeight())
        Column(
            Modifier
                .width(panelWidth(size.width))
                .fillMaxHeight()
                .background(RcTheme.colors.surface)
                .border(RcStroke.hairline, RcTheme.colors.border),
        ) {
            if (state.facts.hasTournaments) HubSections(model::openTournaments)
            HubScroll(state, model, Modifier.weight(1f), showsOpponent = false, showsCard = false)
            if (state.gate == null) PanelFooter { HubButton(state, model, showsNote = size.height >= RcSize.compactStageHeight) }
        }
    }
}

@Composable
private fun HubScroll(state: HubState, model: PlayHubModel, modifier: Modifier, showsOpponent: Boolean, showsCard: Boolean) {
    Column(
        modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = RcSpacing.s12),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterHorizontally,
    ) {
        if (showsOpponent) HubOpponentStrip(state)
        HubChoicesView(state, model, showsCard, Modifier.widthIn(max = CHOICES_MAX).padding(horizontal = RcSpacing.screenMargin))
    }
}

private val CHOICES_MAX = 640.dp

/** "Play · Tournaments" under the brand bar. Tournaments is a screen of its own above this one. */
@Composable
private fun HubSections(onTournaments: () -> Unit) = RcSubNav(
    items = listOf(RcOption(false, "Play"), RcOption(true, "Tournaments")),
    selected = false,
    onSelect = { if (it) onTournaments() },
)

/** "vs Club bot 5+3" and what to expect of them. */
@Composable
private fun HubOpponentStrip(state: HubState) {
    val opponent = state.opponent
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .rcEdges(colors.border, bottom = true)
            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8)
            .testTag("hub-opponent")
            .semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(RcSpacing.sheetGap),
        Alignment.CenterVertically,
    ) {
        RcAvatarView(opponent.initial, Modifier.clearAndSetSemantics {}, RcSize.avatarM, style = RcAvatarStyle.Ink)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcText("vs ${opponent.name}", RcTextRole.NavTitle, Modifier.alignByBaseline(), color = colors.text)
                RcText(state.clock.key, RcTextRole.Axis, Modifier.alignByBaseline(), color = colors.textSoft)
            }
            RcText(opponent.note, RcTextRole.Caption, color = colors.textSoft)
        }
    }
}

/** An upright tablet: the board, the position and three facts, always of one height. */
@Composable
private fun HubPreviewCard(state: HubState) {
    val colors = RcTheme.colors
    val preview = state.preview
    val opponent = state.opponent
    Row(
        Modifier.fillMaxWidth().rcEdges(colors.border, bottom = true).padding(horizontal = RcSpacing.s24, vertical = RcSpacing.s16),
        Arrangement.spacedBy(RcSpacing.s24, Alignment.CenterHorizontally),
    ) {
        RcBoardPicture(preview.board(state.selection.color), preview.label, Modifier.size(PREVIEW_BOARD), BoardLook.Live)
        Column(Modifier.weight(1f).widthIn(max = CHOICES_MAX), Arrangement.spacedBy(RcSpacing.s6)) {
            RcOverline("Preview · ${state.clock.key}")
            RcText(preview.name, RcTextRole.SectionSerif, color = colors.text)
            RcText(preview.note, RcTextRole.ButtonSecondary, color = colors.textSoft)
            Column(Modifier.padding(top = RcSpacing.s8)) {
                PreviewFact("Opponent", "vs ${opponent.name}", opponent.note)
                PreviewFact("Time Control", state.clock.poolLabel)
                PreviewFact("Colour", state.selection.color.sentence)
            }
        }
    }
}

private val PREVIEW_BOARD = 300.dp

@Composable
private fun PreviewFact(name: String, value: String, note: String? = null) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .rcEdges(colors.border, top = true)
            .padding(vertical = RcSpacing.s8)
            .semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(RcSpacing.s12),
    ) {
        RcText(name, RcTextRole.ButtonSecondary, color = colors.textSoft)
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
            RcText(value, RcTextRole.Button, color = colors.text, textAlign = TextAlign.End)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft, textAlign = TextAlign.End)
        }
    }
}

/** The board with both players, beside the choices. */
@Composable
private fun HubBoardColumn(state: HubState, modifier: Modifier) = BoxWithConstraints(modifier, Alignment.Center) {
    val compact = maxHeight < RcSize.compactStageHeight
    val bars: Dp = (if (compact) RcSize.playerBarCompact else RcSize.playerBar) * 2
    val side = min(min(maxWidth, maxHeight - bars), RcSize.maxBoardPlay).coerceAtLeast(0.dp)
    val clock = RcClockFace.Idle(state.clock.initialSeconds * 1_000L)
    val opponent = state.opponent
    Column(Modifier.width(side)) {
        RcPlayerBar(
            opponent.player,
            BoardEdge.Bottom,
            note = RcPlayerNote(opponent.note),
            clock = clock,
            clockLabel = "Time control",
            compact = compact,
        )
        RcBoardPicture(state.preview.board(state.selection.color), state.preview.label, Modifier.size(side), BoardLook.Live)
        RcPlayerBar(
            ownPlayer(state.me?.user, state.rating),
            BoardEdge.Top,
            note = RcPlayerNote(state.selection.color.sentence),
            clock = clock,
            clockLabel = "Time control",
            compact = compact,
        )
    }
}

/** The main button, and under it why it does not work or what to know. */
@Composable
private fun HubButton(state: HubState, model: PlayHubModel, showsNote: Boolean) {
    val tab = state.selection.tab
    WideButton(
        HubCopy.button(tab),
        onClick = model::play,
        modifier = Modifier.testTag("hub-play"),
        icon = RcIcon.TabPlay,
        enabled = state.canPlay,
        loading = state.facts.isCreating,
        loadingLabel = HubCopy.creating(tab),
    )
    val failure = state.facts.failure
    if (failure is HubFailure.Wait) {
        ButtonNote(HubCopy.rateLimited(secondsLeft(failure.until)), color = RcTheme.colors.warn)
    } else {
        val note = state.blockedNote ?: state.remark ?: state.note.takeIf { showsNote }
        if (note != null) ButtonNote(note, Modifier.testTag("hub-note"))
    }
}

@Composable
private fun HubSkeleton() = Box(Modifier.fillMaxSize().background(RcTheme.colors.bg), Alignment.TopCenter) {
    RcSkeletonRegion(Modifier.widthIn(max = CHOICES_MAX).fillMaxWidth()) {
        Column(
            Modifier.padding(horizontal = RcSpacing.screenMargin).padding(top = RcSize.subNav + RcSpacing.s8),
            Arrangement.spacedBy(RcSpacing.s16),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap), verticalAlignment = Alignment.CenterVertically) {
                RcSkeleton(Modifier.size(RcSize.avatarM), circle = true)
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                    RcSkeleton(Modifier.size(140.dp, RcSpacing.s12))
                    RcSkeleton(Modifier.size(96.dp, RcSpacing.s8))
                }
            }
            RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
            RcSkeleton(Modifier.size(96.dp, RcSpacing.s12))
            RcSkeleton(Modifier.fillMaxWidth().height(RcSize.chip * 3 + RcSpacing.s6 * 2))
            RcSkeleton(Modifier.size(72.dp, RcSpacing.s12))
            RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
            RcSkeleton(Modifier.fillMaxWidth().height(112.dp))
        }
    }
}
