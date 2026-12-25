package tech.playchess.replaychess.feature.coach

import android.content.ClipData
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoard
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.RcCoachMark
import tech.playchess.replaychess.core.board.game.RcMoveOverline
import tech.playchess.replaychess.core.board.game.RcMoveProse
import tech.playchess.replaychess.core.board.game.rcMoveProse
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.CoachSuggestion
import tech.playchess.replaychess.core.data.model.PlyExplain
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.MemberGate
import tech.playchess.replaychess.core.data.service.OnReconnect
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcMemberGate
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextArea
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastInset
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** RV9 and RV10: questions about one game, or in general. */
@Composable
internal fun CoachScreen(link: CoachLink) = CoachScreen(hiltViewModel<CoachModel, CoachModel.Factory> { it.create(link) })

@Composable
internal fun CoachScreen(model: CoachModel) {
    val navigator = LocalNavigator.current
    val overlays = LocalRcOverlays.current
    val voice = rememberCoachVoice()
    var wasShown by remember { mutableStateOf(false) }
    LifecycleResumeEffect(model) {
        // The first time it loads by itself.
        if (wasShown) model.shown()
        wasShown = true
        onPauseOrDispose { }
    }
    var hasAsked by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(model.phase) {
        if (model.phase == CoachModel.Phase.Ready && !hasAsked) {
            hasAsked = true
            model.askLinked()
        }
    }
    LaunchedEffect(voice.hasFailed) {
        if (voice.hasFailed) overlays.toast(RcToast("This phone has no English voice to read with.", RcToastKind.Error))
        voice.hasFailed = false
    }
    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        RcTopBar(title = "Ask the coach", leading = { RcBackButton(null, navigator::pop) })
        Box(Modifier.weight(1f)) {
            Announcements(model)
            Content(model, voice)
        }
    }
    Consent(model)
}

@Composable
private fun Content(model: CoachModel, voice: CoachVoice) {
    val navigator = LocalNavigator.current
    when (val phase = model.phase) {
        CoachModel.Phase.Loading, CoachModel.Phase.NeedsPermission -> Loading()
        CoachModel.Phase.Ready, CoachModel.Phase.NotReady -> CoachStage(model, voice)
        is CoachModel.Phase.Locked -> if (model.context == null) Page { Members(phase.reason) } else CoachStage(model, voice)
        CoachModel.Phase.NoGames -> Page {
            val canImport = LocalAppServices.current.session.state.collectAsState().value.me?.flag("import-v3") == true
            RcEmptyState(
                "The Coach Needs a Game to Look At",
                "Play a game or import yours, and the coach will go through it with you.",
                art = RcArt.Coach,
                icon = RcIcon.AskCoach,
                action = RcAction("Play a Game") { navigator.switchTab(AppTab.Play) },
                link = if (canImport) RcAction("Import Games") { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) } else null,
            )
        }
        CoachModel.Phase.Missing -> Page {
            RcEmptyState(
                "We Couldn’t Find That Game",
                "The link may be wrong, or this game isn’t one of yours.",
                art = RcArt.Error404,
                icon = RcIcon.Search,
                action = RcAction("Back to My Games") { navigator.switchTab(AppTab.Review) },
            )
        }
        is CoachModel.Phase.Failed -> Page {
            val isOffline = phase.error.isConnectionProblem
            if (isOffline) OnReconnect(model::tryAgain)
            RcErrorState(
                "The Coach Couldn’t Load",
                if (isOffline) "Check your connection and try again." else "Something went wrong on our side.",
                art = if (isOffline) RcArt.Offline else RcArt.Error500,
                icon = if (isOffline) RcIcon.Offline else RcIcon.StatusWarn,
                action = RcAction("Try Again", onClick = model::tryAgain),
            )
        }
    }
}

/** A page of text in the place of the conversation. */
@Composable
private fun Page(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom)),
    horizontalAlignment = Alignment.CenterHorizontally,
    content = content,
)

private fun gate(reason: PaywallReason) =
    MemberGate.of(reason, offer = "Ask about any move of your games. ${CoachText.CHECKED}", keep = "asking the coach")

/** In place of the coach when there is no membership (ruling R12). No price: it comes from the store (R29). */
@Composable
private fun Members(reason: PaywallReason) {
    val navigator = LocalNavigator.current
    val gate = gate(reason)
    RcMemberGate(
        gate.title,
        gate.message,
        gate.button,
        { navigator.showPaywall(reason) },
        Modifier.padding(RcSpacing.screenMargin).widthIn(max = RcSize.readableMaxWidth),
    )
}

/** SY10. It is up as long as nobody has answered; "Not Now" and closing it leave the coach. */
@Composable
private fun Consent(model: CoachModel) {
    val navigator = LocalNavigator.current
    val isNeeded = model.phase == CoachModel.Phase.NeedsPermission
    var isLeaving by remember { mutableStateOf(false) }
    var isUp by remember { mutableStateOf(false) }
    if (isNeeded && !isLeaving) isUp = true
    if (!isUp) return
    CoachConsent(
        isOpen = isNeeded && !isLeaving,
        onAllow = model::allow,
        onDecline = {
            model.decline()
            isLeaving = true
        },
        onPrivacy = { navigator.push(AppRoute.Legal(LegalDocument.Privacy)) },
        onDismiss = { isLeaving = true },
        onGone = {
            isUp = false
            if (isLeaving) navigator.pop()
        },
    )
}

/** What a screen reader is told without moving to it: a note, and the whole answer when it is there. */
@Composable
private fun Announcements(model: CoachModel) {
    var words by remember { mutableStateOf("") }
    val notice = model.notice
    LaunchedEffect(notice) {
        when (notice) {
            CoachModel.Notice.IllegalMove -> words = CoachText.ILLEGAL
            CoachModel.Notice.InFlight -> words = CoachText.IN_FLIGHT
            else -> Unit
        }
    }
    LaunchedEffect(model) {
        var before: String? = null
        snapshotFlow { model.active }.collect { now ->
            if (now == null) model.turns.lastOrNull { it.id == before }?.answer?.let { words = it.spoken }
            before = now
        }
    }
    Spacer(
        Modifier.size(1.dp).semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = words
        },
    )
}

// The board and the conversation

/** The board is small: the words matter here. With the keyboard open there may be no room for it. */
internal fun coachBoard(size: DpSize): Dp {
    val room = size.height - ConversationMin
    val wanted = maxOf(184.dp, minOf(size.height * 0.34f, size.width - RcSpacing.screenMargin * 2, 420.dp))
    return if (room < 120.dp) 0.dp else minOf(wanted, room, size.width)
}

private val ConversationMin = 264.dp
private val PanelWidth = 440.dp
private val ChipWidth = 320.dp

/** The room above what the keyboard will take, and above the navigation bar. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Stage(content: @Composable (size: DpSize, isWide: Boolean) -> Unit) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val bottom = WindowInsets.imeAnimationTarget.union(WindowInsets.navigationBars).asPaddingValues().calculateBottomPadding()
    content(DpSize(maxWidth, maxHeight - bottom), maxWidth >= 700.dp && maxWidth > maxHeight)
}

@Composable
private fun CoachStage(model: CoachModel, voice: CoachVoice) = Stage { size, isWide ->
    // Large words need the room more than the board does; the button brings it back.
    val isLarge = isLargeText()
    /** The conversation has the whole height, the board is away. */
    var isExpanded by rememberSaveable { mutableStateOf(isLarge) }
    if (isWide) {
        Row {
            Box(Modifier.weight(1f).fillMaxHeight(), Alignment.Center) {
                val side = minOf(size.width - PanelWidth - RcSpacing.s32, size.height - RcSpacing.s32, RcSize.maxBoardReview)
                Board(model, Modifier.size(side.coerceAtLeast(184.dp)))
            }
            Conversation(model, voice, null, { }, Modifier.width(PanelWidth).fillMaxHeight().rcEdges(RcTheme.colors.border, left = true))
        }
    } else {
        val side = coachBoard(size)
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (!isExpanded && side > 0.dp) Board(model, Modifier.padding(bottom = RcSpacing.s12).size(side))
            Conversation(
                model,
                voice,
                isExpanded.takeIf { side > 0.dp || isExpanded },
                { isExpanded = it },
                Modifier.weight(1f).fillMaxWidth().rcEdges(RcTheme.colors.border, top = true),
            )
        }
    }
}

@Composable
private fun Board(model: CoachModel, modifier: Modifier) {
    val board = model.board
    if (board == null) {
        RcBoardPicture(BoardModel("8/8/8/8/8/8/8/8 w - - 0 1"), "The board appears when the review is ready", modifier, BoardLook.Live)
        return
    }
    val focus = LocalFocusManager.current
    RcBoard(board, modifier, BoardLook.Live, model.boardLabel) { event ->
        when (event) {
            is BoardEvent.Move -> {
                focus.clearFocus()
                model.play(event.move)
            }
            is BoardEvent.Illegal -> model.illegal()
            else -> Unit
        }
    }
}

/** @param isExpanded null: there is no board to make room for */
@Composable
private fun Conversation(model: CoachModel, voice: CoachVoice, isExpanded: Boolean?, onExpand: (Boolean) -> Unit, modifier: Modifier) {
    val list = rememberLazyListState()
    val log = remember(list) { LogScroll(list) }
    log.Follow(model)
    Column(modifier.background(RcTheme.colors.surface).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))) {
        Header(CoachText.about(model.context), isExpanded, onExpand)
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("coach-log"),
            list,
            contentPadding = PaddingValues(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s20),
        ) {
            if (model.hasOlder) item("older") { Older(model, list) }
            if (model.turns.isEmpty()) intro(model) else items(model.turns, { it.id }) { CoachTurnView(it, actions(model, voice, it) { onExpand(false) }) }
            val explain = model.explain
            if (explain != null && model.phase == CoachModel.Phase.Ready) item("explain") { ExplainCard(explain, model.canAsk, model::askExplanation) }
            if (model.phase == CoachModel.Phase.NotReady) item("not-ready") { NotReady(model) }
        }
        val isWriting = model.active != null && model.turns.lastOrNull()?.answer?.sentences?.isNotEmpty() == true
        Footer(model, onNewAnswer = if (isWriting && !log.follows) log::follow else null)
    }
}

/** Keeps the end of the conversation in view, from the first question on, until the person scrolls away from it. */
private class LogScroll(private val list: LazyListState) {
    var follows by mutableStateOf(false)
        private set

    /** The scroll that goes on is ours, not the person's. */
    private var isOurs = false

    suspend fun toEnd(animated: Boolean = true) {
        // What is new has to be laid out first.
        withFrameNanos { }
        val last = list.layoutInfo.totalItemsCount - 1
        if (last < 0) return
        isOurs = true
        try {
            // The end of the last one, however long it is.
            if (animated) list.animateScrollToItem(last, FAR) else list.scrollToItem(last, FAR)
        } finally {
            isOurs = false
        }
    }

    /** Goes to the end, and stays there. */
    fun follow() {
        follows = true
    }

    @Composable
    fun Follow(model: CoachModel) {
        val isLoaded = model.context != null
        LaunchedEffect(isLoaded) {
            if (isLoaded && model.turns.isNotEmpty()) {
                toEnd(animated = false)
                follows = true
            }
        }
        LaunchedEffect(this) {
            launch { list.interactionSource.interactions.collect { if (it is DragInteraction.Start) follows = false } }
            launch {
                snapshotFlow { list.isScrollInProgress }.collect { isScrolling ->
                    if (isScrolling) {
                        if (!isOurs) follows = false
                    } else if (!list.canScrollForward && model.turns.isNotEmpty()) {
                        follows = true
                    }
                }
            }
            snapshotFlow { follows && !list.isScrollInProgress && list.canScrollForward }.collect { if (it) toEnd() }
        }
        val count = remember { mutableIntStateOf(model.turns.size) }
        LaunchedEffect(model.turns.size) {
            if (model.turns.size > count.intValue && model.active != null) follow()
            count.intValue = model.turns.size
        }
    }

    private companion object {
        const val FAR = 100_000
    }
}

/** "After 18…Bg3 · vs tal_fan_77" */
@Composable
private fun Header(about: String, isExpanded: Boolean?, onExpand: (Boolean) -> Unit) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.touchTarget)
        .rcEdges(RcTheme.colors.borderSubtle, bottom = true)
        .padding(start = RcSpacing.screenMargin, end = if (isExpanded == null) RcSpacing.screenMargin else 0.dp),
    Arrangement.spacedBy(RcSpacing.s8),
    Alignment.CenterVertically,
) {
    RcMoveOverline(about, Modifier.weight(1f), maxLines = 3)
    if (isExpanded != null) {
        RcIconButton(
            RcIcon.Disclosure,
            if (isExpanded) "Show Board" else "Expand Conversation",
            Modifier.rotate(if (isExpanded) 0f else 180f),
        ) { onExpand(!isExpanded) }
    }
}

@Composable
private fun Older(model: CoachModel, list: LazyListState) {
    LaunchedEffect(model.turns.firstOrNull()?.id) {
        val first = model.turns.firstOrNull()?.id
        model.loadOlder()
        // The person keeps their place.
        val at = model.turns.indexOfFirst { it.id == first }
        if (at > 0) list.requestScrollToItem(at + if (model.hasOlder) 1 else 0)
    }
    Box(Modifier.fillMaxWidth().heightIn(min = RcSize.touchTarget).semantics { contentDescription = "Loading older questions" }, Alignment.Center) {
        RcSpinner(color = RcTheme.colors.textSoft)
    }
}

private fun LazyListScope.intro(model: CoachModel) {
    val starter = model.view?.starter?.sentences.orEmpty()
    if (starter.isNotEmpty()) {
        item("starter") {
            Row(Modifier.semantics(mergeDescendants = true) { }, Arrangement.spacedBy(RcSpacing.sheetGap)) {
                RcCoachMark()
                Column(Modifier.weight(1f).padding(top = RcSpacing.s2), Arrangement.spacedBy(RcSpacing.s8)) {
                    starter.forEachIndexed { index, sentence ->
                        RcMoveProse(sentence, RcTextRole.Body, color = if (index == 0) RcTheme.colors.text else RcTheme.colors.textSoft)
                    }
                }
            }
        }
    } else if (model.phase != CoachModel.Phase.NotReady) {
        item("intro") {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                val about = if (model.isGeneral) "your games" else "this position"
                RcText("What would you like to know about $about?", RcTextRole.Heading, Modifier.semantics { heading() }, color = RcTheme.colors.text)
                val how = if (model.canAskWhatIf) {
                    "Ask in your own words, pick a question below, or play a move on the board to ask “what if”."
                } else {
                    "Ask in your own words, or pick a question below."
                }
                RcText("$how ${CoachText.CHECKED}", RcTextRole.Body, color = RcTheme.colors.textSoft)
            }
        }
    }
    if (model.showsQuestionRows) {
        item("questions") {
            Column {
                RcOverline("Suggested questions", Modifier.padding(bottom = RcSpacing.s8))
                model.view?.suggestions.orEmpty().forEach { QuestionRow(it, model.canAsk) { model.ask(it) } }
            }
        }
    }
}

/** In a new conversation about a game the questions are rows; later they are chips above the field. */
private val CoachModel.showsQuestionRows: Boolean
    get() = turns.isEmpty() && !isGeneral && phase == CoachModel.Phase.Ready && explain == null && !view?.suggestions.isNullOrEmpty()

@Composable
private fun QuestionRow(question: CoachSuggestion, canAsk: Boolean, onAsk: () -> Unit) = Row(
    Modifier
        .fillMaxWidth()
        .heightIn(min = RcSize.buttonLarge)
        .rcEdges(RcTheme.colors.borderSubtle, top = true)
        .clickable(enabled = canAsk, role = Role.Button, onClick = onAsk)
        .padding(vertical = RcSpacing.s8),
    Arrangement.spacedBy(RcSpacing.s12),
    Alignment.CenterVertically,
) {
    RcMoveProse(question.label, RcTextRole.Body, Modifier.weight(1f), color = if (canAsk) RcTheme.colors.text else RcTheme.colors.textDisabled)
    RcIconImage(RcIcon.Forward, tint = if (canAsk) RcTheme.colors.textSoft else RcTheme.colors.textDisabled)
}

@Composable
private fun actions(model: CoachModel, voice: CoachVoice, turn: CoachTurn, onShowBoard: () -> Unit): TurnActions {
    val navigator = LocalNavigator.current
    val services = LocalAppServices.current
    val overlays = LocalRcOverlays.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val answer = turn.answer
    val sound = services.prefs.preferences.collectAsState().value.sound
    val hasVoice = services.session.state.collectAsState().value.me?.flag("coach-voice") == true && sound.coachVoice
    val drawing = when {
        answer == null || answer.isWorking -> null
        model.isElsewhere(answer) -> TurnActions.Drawing("Go to This Position", RcIcon.Forward) { model.open(turn.id) }
        model.drawing(answer) == null -> null
        model.shown == turn.id -> TurnActions.Drawing("Hide Arrows", RcIcon.EngineLineOnly) { model.toggleDrawing(turn.id) }
        else -> TurnActions.Drawing("Show on Board", RcIcon.EngineLineOnly) {
            model.toggleDrawing(turn.id)
            onShowBoard()
        }
    }
    return TurnActions(
        drawing = drawing,
        listen = if (hasVoice && answer != null) {
            TurnActions.Listen(voice.speaking == turn.id) { voice.toggle(turn.id, answer.text, sound.voiceRate.toFloatOrNull() ?: 1f) }
        } else {
            null
        },
        copy = {
            scope.launch {
                clipboard.setClipEntry(ClipData.newPlainText("Answer", answer?.text.orEmpty()).toClipEntry())
                // A newer Android says so itself.
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) overlays.toast(RcToast("Copied", RcToastKind.Success))
            }
        },
        report = { answer?.ref?.let { navigator.present(AppRoute.Report(ReportTarget.CoachAnswer(it))) } },
        retry = { model.retry(turn.id) }.takeIf { answer?.canRetry == true && model.canAsk },
    )
}

@Composable
private fun ExplainCard(explain: PlyExplain, canAsk: Boolean, onAsk: () -> Unit) = RcCard(gap = RcSpacing.s8) {
    RcOverline("Explain this move")
    Row(Modifier.semantics(mergeDescendants = true) { }, Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterVertically) {
        RcMoveGrade.entries.firstOrNull { it.key == explain.judgement.key }?.let { RcGradeBadge(it, description = null) }
        val move = rcMoveProse(explain.san, RcTextRole.Body, setOf(explain.san))
        val from = listOf(explain.label, "from your review").filter(String::isNotEmpty).joinToString(" · ")
        RcText(buildAnnotatedString { append(move); append(" · $from") }, RcTextRole.Body, color = RcTheme.colors.text)
    }
    RcText("The coach will explain why this move was marked, using the engine’s line.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
    RcButton("Explain ${explain.san}", onAsk, Modifier.padding(top = RcSpacing.s4), icon = RcIcon.AskCoach, enabled = canAsk)
}

@Composable
private fun NotReady(model: CoachModel) {
    val navigator = LocalNavigator.current
    val analysis = model.context?.analysis ?: return
    val hasFailed = analysis.status == AnalysisStatus.Failed || analysis.status == AnalysisStatus.Skipped
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcText(
            if (hasFailed) "The review couldn’t finish, so the coach has nothing to check against yet." else "The coach can answer once the review is ready.",
            RcTextRole.Body,
            color = RcTheme.colors.text,
        )
        if (!hasFailed && analysis.totalPlies > 0) {
            val share = analysis.gradedPlies.toFloat() / analysis.totalPlies
            RcProgressBar(share, "Analysis")
            RcText("Analysing · ${(share * 100).toInt()}%", RcTextRole.Ui, color = RcTheme.colors.textSoft)
        }
        model.link.gameRef?.let { ref ->
            RcButton("Open the Review", { navigator.replace(AppRoute.Review(ref)) }, variant = RcButtonVariant.Secondary)
        }
    }
}

// What stands under the conversation

@Composable
private fun Footer(model: CoachModel, onNewAnswer: (() -> Unit)?) {
    val phase = model.phase
    val locked = phase as? CoachModel.Phase.Locked
    if (locked == null && phase != CoachModel.Phase.Ready) return
    val density = LocalDensity.current
    var height by remember { mutableIntStateOf(0) }
    RcToastInset(with(density) { height.toDp() })
    Column(
        Modifier
            .fillMaxWidth()
            .onSizeChanged { height = it.height }
            .rcEdges(RcTheme.colors.borderSubtle, top = true)
            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
        Arrangement.spacedBy(RcSpacing.s8),
    ) {
        if (locked != null) return@Column LockedNote(locked.reason)
        if (onNewAnswer != null) {
            RcButton(
                "New Answer",
                onNewAnswer,
                Modifier.align(Alignment.CenterHorizontally),
                variant = RcButtonVariant.Secondary,
                size = RcButtonSize.Small,
                icon = RcIcon.NewAnswer,
            )
        }
        val isOnline by LocalAppServices.current.system.online.collectAsState()
        Notes(model)
        if (!model.isPaused) {
            if (!model.showsQuestionRows && model.draft.text.isEmpty()) Chips(model, isOnline)
            Composer(model, isOnline)
        }
        Labels(model)
    }
}

/** The membership ended meanwhile: what was asked stays readable. */
@Composable
private fun LockedNote(reason: PaywallReason) {
    val navigator = LocalNavigator.current
    val gate = gate(reason)
    Column(Modifier.testTag("members-only").padding(vertical = RcSpacing.s4), Arrangement.spacedBy(RcSpacing.s8)) {
        RcText(gate.title, RcTextRole.Button, Modifier.semantics { heading() }, color = RcTheme.colors.text)
        RcText(gate.message, RcTextRole.Ui, color = RcTheme.colors.textSoft)
        RcButton(gate.button, { navigator.showPaywall(reason) }, Modifier.fillMaxWidth(), size = RcButtonSize.Large)
    }
}

@Composable
private fun Notes(model: CoachModel) {
    val navigator = LocalNavigator.current
    val clock = LocalAppServices.current.clock
    val quota = model.quota
    if (model.isPaused && quota != null) {
        Column {
            RcText(CoachText.limit(quota), RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
            RcButton("About Fair Use", { navigator.push(AppRoute.Help()) }, variant = RcButtonVariant.Text)
        }
        LaunchedEffect(quota.resetsAt) {
            delay(((quota.resetsAt.isoMillis() ?: return@LaunchedEffect) - clock.nowMillis()).coerceAtLeast(0) + 500)
            model.unlock()
        }
    }
    when (val notice = model.notice) {
        CoachModel.Notice.IllegalMove -> Note(CoachText.ILLEGAL)
        CoachModel.Notice.InFlight -> Note(CoachText.IN_FLIGHT)
        CoachModel.Notice.Gone -> Note(CoachText.GONE)
        is CoachModel.Notice.Burst -> {
            val left = remember(notice) { mutableLongStateOf(notice.until - clock.nowMillis()) }
            Note(CoachText.burst(((left.longValue + 999) / 1_000).toInt()))
            LaunchedEffect(notice) {
                while (left.longValue > 0) {
                    delay(1_000)
                    left.longValue = notice.until - clock.nowMillis()
                }
                model.unlock()
            }
        }
        null -> Unit
    }
}

@Composable
private fun Note(text: String) = RcText(text, RcTextRole.Ui, color = RcTheme.colors.textSoft)

@Composable
private fun Chips(model: CoachModel, isOnline: Boolean) {
    val suggestions = model.view?.suggestions.orEmpty()
    if (suggestions.isEmpty()) return
    val focus = LocalFocusManager.current
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), Arrangement.spacedBy(RcSpacing.s8)) {
        suggestions.forEach { suggestion ->
            RcChip(
                suggestion.label,
                selected = false,
                onClick = {
                    focus.clearFocus()
                    model.ask(suggestion)
                },
                // A scrolling row has no width of its own; without a limit a chip has no room for its words.
                modifier = Modifier.widthIn(max = ChipWidth),
                enabled = model.canAsk && isOnline,
            )
        }
    }
}

@Composable
private fun isLargeText(): Boolean = LocalDensity.current.fontScale >= 1.4f

@Composable
private fun Composer(model: CoachModel, isOnline: Boolean) {
    val focus = LocalFocusManager.current
    val canSend = model.canSend && isOnline
    val send = {
        focus.clearFocus()
        model.send()
    }
    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.Bottom) {
            val label = if (model.isGeneral) "Ask about your games" else "Ask about this position"
            val isLarge = isLargeText()
            RcTextArea(
                model.draft,
                label,
                Modifier
                    .weight(1f)
                    .testTag("coach-question")
                    .onPreviewKeyEvent { event ->
                        // The Enter key of a real keyboard sends; with Shift it is a new line.
                        val isEnter = event.key == Key.Enter && !event.isShiftPressed
                        if (isEnter && event.type == KeyEventType.KeyDown && canSend) send()
                        isEnter
                    },
                placeholder = when {
                    !isOnline -> if (isLarge) "Offline" else "Needs a connection"
                    // The long one would end in the middle.
                    isLarge -> "Ask"
                    else -> label
                },
                minLines = 1,
                maxLines = 4,
            )
            if (model.active != null) {
                RcIconButton(
                    RcIcon.Stop,
                    "Stop Answer",
                    Modifier.testTag("coach-stop"),
                    RcIconButtonVariant.Outline,
                    loading = model.isStopping,
                    onClick = model::stop,
                )
            } else {
                RcIconButton(
                    RcIcon.Forward,
                    "Send Question",
                    Modifier.testTag("coach-send"),
                    if (canSend) RcIconButtonVariant.Solid else RcIconButtonVariant.Outline,
                    enabled = canSend,
                    onClick = send,
                )
            }
        }
        val length = model.question.length
        if (length > model.maxQuestion - 50) {
            RcText("$length / ${model.maxQuestion}", RcTextRole.Tag, color = if (length > model.maxQuestion) RcTheme.colors.bad else RcTheme.colors.textSoft)
        }
    }
}

/** What is left of the fair use, and the engine's line. */
@Composable
private fun Labels(model: CoachModel) {
    var showsLine by rememberSaveable { mutableStateOf(false) }
    val clock = LocalAppServices.current.clock
    val line = model.view?.engineLine
    if (showsLine && line != null) {
        val words = rcMoveProse(CoachText.line(line), RcTextRole.Ui)
        RcText(buildAnnotatedString { append("Engine line: "); append(words) }, RcTextRole.Ui, color = RcTheme.colors.text)
    }
    FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        val quota = model.quota
        val label = if (model.isPaused && quota != null) {
            val now by produceMinutes(clock::nowMillis)
            CoachText.pause(quota, now)
        } else {
            quota?.label.orEmpty()
        }
        RcText(label, RcTextRole.Tag, Modifier.padding(end = RcSpacing.s8), color = RcTheme.colors.textSoft)
        if (model.whatIf != null && model.active == null) {
            RcButton("Back to Position", model::backToPosition, variant = RcButtonVariant.Text, size = RcButtonSize.Small)
        } else if (line != null) {
            RcButton(if (showsLine) "Hide Engine Line" else "Engine Line", { showsLine = !showsLine }, variant = RcButtonVariant.Text, size = RcButtonSize.Small)
        }
    }
}

@Composable
private fun produceMinutes(now: () -> Long) = remember { mutableLongStateOf(now()) }.also { state ->
    LaunchedEffect(state) {
        while (true) {
            delay(60_000 - state.longValue % 60_000)
            state.longValue = now()
        }
    }
}

@Composable
private fun Loading() = Stage { size, isWide ->
    RcSkeletonRegion(label = "Loading the coach…") {
        val side = if (isWide) minOf(size.width - PanelWidth, size.height) - RcSpacing.s32 else coachBoard(size)
        Column(Modifier.padding(horizontal = RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s16)) {
            if (side > 0.dp) RcSkeleton(Modifier.align(Alignment.CenterHorizontally).size(side))
            RcSkeleton(Modifier.size(180.dp, 10.dp))
            if (!isWide) RcSkeletonText(Modifier.fillMaxWidth())
        }
    }
}
