package tech.playchess.replaychess.feature.play.hub

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.HubPosition
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChipGrid
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcMenu
import tech.playchess.replaychess.core.designsystem.component.RcMenuItem
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcRemovableChip
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSlider
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTick
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.BOT_STRENGTHS
import tech.playchess.replaychess.feature.play.shared.PositionToShare
import tech.playchess.replaychess.feature.play.shared.rememberShareSheet
import tech.playchess.replaychess.feature.play.support.ChoiceBar
import tech.playchess.replaychess.feature.play.support.Hint
import tech.playchess.replaychess.feature.play.support.LabelledChoice
import tech.playchess.replaychess.feature.play.support.MemberCard
import tech.playchess.replaychess.feature.play.support.isLargeText
import tech.playchess.replaychess.feature.play.support.pool
import tech.playchess.replaychess.feature.play.support.poolLabel
import tech.playchess.replaychess.feature.play.support.previewSide
import tech.playchess.replaychess.feature.play.support.sentence
import tech.playchess.replaychess.feature.play.support.title

/**
 * Everything between the opponent and the button: the four kinds of games and their options.
 *
 * @param showsCard the card with the starting position; a large board shows it otherwise
 */
@Composable
internal fun HubChoicesView(state: HubState, model: PlayHubModel, showsCard: Boolean, modifier: Modifier = Modifier) {
    val selection = state.selection
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
        val liveGame = state.facts.liveGame
        if (liveGame != null) {
            HubNote(HubCopy.liveGame(liveGame.opponent), "Return to Game", model::openLiveGame, Modifier.testTag("hub-live-game"))
        } else if (state.facts.deviceGame != null && selection.tab == PlayTab.Bot) {
            HubNote(HubCopy.DEVICE_GAME_OPEN, "Continue", model::openDeviceGame)
        }
        LabelledChoice("New Game") {
            ChoiceBar(PlayTab.entries.map { RcOption(it, it.name) }, selection.tab, model::chooseTab, "New Game")
        }
        HubFailureBanner(state, model)
        val gate = state.gate
        if (gate != null) {
            MemberCard(gate, HubCopy.membership(selection.tab), model::openPaywall)
        } else {
            when (selection.tab) {
                PlayTab.Legend -> LegendPicker(state, model)
                PlayTab.Bot -> {
                    state.facts.opening?.let { opening ->
                        LabelledChoice("Opening") { RcRemovableChip(opening.name, model::forgetOpening) }
                    }
                    BotSlider(selection.strength, state.blitzRating, model::chooseStrength)
                }
                PlayTab.Friend -> FriendOptions(state, model)
                PlayTab.Online -> OnlineOptions(state, model)
            }
            TimeControl(state, model)
            LabelledChoice("Colour") {
                ChoiceBar(ColorChoice.entries.map { RcOption(it, it.title) }, selection.color, model::chooseColor, "Colour")
            }
            val opponent = selection.opponent
            if (selection.tab == PlayTab.Friend && opponent != null) Hint(HubCopy.opponentHint(opponent))
            if (showsCard) StartCard(state)
        }
    }
}

@Composable
private fun HubFailureBanner(state: HubState, model: PlayHubModel) = when (val failure = state.facts.failure) {
    is HubFailure.Error ->
        RcBanner(failure.text, Modifier.testTag("hub-error"), RcBannerTone.Bad, actionLabel = "Retry", onAction = model::play)
    HubFailure.Gone -> RcBanner(HubCopy.GONE, tone = RcBannerTone.Bad)
    HubFailure.DailyCap -> RcBanner(HubCopy.DAILY_CAP, tone = RcBannerTone.Warn)
    is HubFailure.Wait, null -> Unit
}

@Composable
private fun TimeControl(state: HubState, model: PlayHubModel) = LabelledChoice("Time Control · ${state.clock.pool}") {
    RcChipGrid(
        ClockPreset.entries.map { RcOption(it, it.key, enabled = !state.isClockLocked || it == state.clock) },
        state.clock,
        { if (!state.isClockLocked) model.chooseClock(it) },
        "Time Control",
        // Three columns of "15+10" do not fit in very large text.
        columns = if (isLargeText()) 2 else 3,
    )
    if (state.isClockLocked) Hint(HubCopy.OWN_CLOCK)
}

// Friend

@Composable
private fun FriendOptions(state: HubState, model: PlayHubModel) {
    val selection = state.selection
    val position = selection.position
    LabelledChoice("Start From") {
        val options = listOfNotNull(
            RcOption(FriendStart.Start, "Start Position"),
            RcOption(FriendStart.Legend, "A Legend Position").takeIf { position != null },
        )
        ChoiceBar(options, selection.friendStart, model::chooseFriendStart, "Start From")
        if (selection.friendStart == FriendStart.Legend && position != null) {
            LegendChoice(position.name, position.sub) { model.chooseTab(PlayTab.Legend) }
        }
    }
    RcSwitchRow(
        "Rated",
        checked = selection.friendRated && state.canBeRated,
        onChange = model::chooseRated,
        note = HubCopy.FRIEND_CASUAL.takeIf { !state.canBeRated },
        enabled = state.canBeRated,
        last = true,
        sidePadding = false,
    )
    Hint(HubCopy.FRIEND_HINT)
}

/** The legend position of a friend game, chosen in the Legend tab. */
@Composable
private fun LegendChoice(name: String, note: String, onChange: () -> Unit) = Row(
    Modifier
        .fillMaxWidth()
        .background(RcTheme.colors.surface)
        .border(RcStroke.hairline, RcTheme.colors.border)
        .padding(start = RcSpacing.s12, end = RcSpacing.s8, top = RcSpacing.s4, bottom = RcSpacing.s4),
    Arrangement.spacedBy(RcSpacing.s8),
    Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
        RcText(name, RcTextRole.UiStrong, color = RcTheme.colors.text)
        RcText(note, RcTextRole.Caption, color = RcTheme.colors.textSoft)
    }
    RcButton("Change", onChange, variant = RcButtonVariant.Text, description = "Change position")
}

// Online

@Composable
private fun OnlineOptions(state: HubState, model: PlayHubModel) {
    if (state.hub?.pod == null) {
        Hint(HubCopy.ONLINE_START_ONLY)
        return
    }
    LabelledChoice("Position") {
        ChoiceBar(
            listOf(RcOption(OnlineStart.Legend, "Legend Position"), RcOption(OnlineStart.Start, "Standard Start")),
            state.selection.onlineStart,
            model::chooseOnlineStart,
            "Position",
        )
    }
    if (state.selection.onlineStart == OnlineStart.Legend) Hint(HubCopy.ONLINE_LEGEND_HINT)
}

// Legend

@Composable
private fun LegendPicker(state: HubState, model: PlayHubModel) {
    if (state.hub?.positions.isNullOrEmpty()) {
        RcEmptyCard(
            HubCopy.NO_POSITIONS_TITLE,
            HubCopy.NO_POSITIONS,
            Modifier.fillMaxWidth(),
            RcIcon.TabLearn,
            RcAction("Browse Legends", onClick = model::openLegends),
        )
        return
    }
    val share = rememberShareSheet()
    LabelledChoice("Legendary Positions") {
        RcSearchField(model.query, HubCopy.SEARCH, Modifier.fillMaxWidth())
        Column(Modifier.fillMaxWidth().background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border)) {
            if (state.found.isEmpty()) {
                Column(Modifier.padding(RcSpacing.cardPaddingCompact), Arrangement.spacedBy(RcSpacing.s6)) {
                    RcText(HubCopy.searchEmpty(state.facts.query), RcTextRole.Button, color = RcTheme.colors.text)
                    Hint(HubCopy.SEARCH_HINT)
                    RcButton("Clear Search", model::clearSearch, variant = RcButtonVariant.Text)
                }
            }
            state.found.forEachIndexed { index, position ->
                LegendRow(
                    position,
                    isSelected = position.slug == state.selection.position?.slug,
                    isLast = index == state.found.lastIndex,
                    onSelect = { model.choosePosition(position.slug) },
                    onShare = { share(PositionToShare.of(position)) },
                )
            }
        }
    }
}

@Composable
private fun LegendRow(position: HubPosition, isSelected: Boolean, isLast: Boolean, onSelect: () -> Unit, onShare: () -> Unit) {
    val colors = RcTheme.colors
    val haptics = LocalAppServices.current.haptics
    val taps = remember { MutableInteractionSource() }
    val isPressed by taps.collectIsPressedAsState()
    var hasMenu by remember { mutableStateOf(false) }
    val large = isLargeText()
    val select = {
        if (!isSelected) {
            haptics.perform(HapticCue.ValueStep)
            onSelect()
        }
    }
    val theme: @Composable () -> Unit = { position.theme?.let { RcTag(it) } }
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .testTag("hub-legend-${position.slug}")
                .background(if (isSelected || isPressed) colors.fill else Color.Transparent)
                .rcEdges(colors.border, bottom = !isLast)
                .then(if (isSelected) Modifier.rcEdges(colors.accent, left = true, width = RcStroke.rule) else Modifier)
                .combinedClickable(taps, indication = null, onLongClick = { hasMenu = true }, onClick = select)
                .clearAndSetSemantics {
                    contentDescription = listOfNotNull(position.name, position.sub, position.theme).filter(String::isNotEmpty).joinToString(", ")
                    role = Role.RadioButton
                    selected = isSelected
                    onClick { select(); true }
                    customActions = listOf(CustomAccessibilityAction("Share Position") { onShare(); true })
                }
                .heightIn(min = RcSize.rowHub)
                .padding(horizontal = RcSpacing.sheetGap, vertical = RcSpacing.s6),
            Arrangement.spacedBy(RcSpacing.sheetGap),
            Alignment.CenterVertically,
        ) {
            RcMiniBoard(position.fen, "", orientation = position.heroSide, size = RcSize.touchTarget)
            Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(position.name, RcTextRole.Button, color = colors.text)
                RcText(position.sub, RcTextRole.Caption, color = colors.textSoft)
                if (large) theme()
            }
            if (!large) theme()
        }
        RcMenu(hasMenu, { hasMenu = false }, listOf(RcMenuItem("Share Position", RcIcon.Share) { onShare() }))
    }
}

// Bot

@Composable
private fun BotSlider(strength: Int, rating: Int?, onChoose: (Int) -> Unit) {
    val steps = BOT_STRENGTHS
    val caption = HubCopy.strengthCaption(strength, rating)
    fun step(value: Float): Int = steps[Math.round(value).coerceIn(steps.indices)]
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().clearAndSetSemantics {}, Arrangement.SpaceBetween) {
            RcOverline("Strength", Modifier.alignByBaseline())
            RcText(bold("$strength"), RcTextRole.Move, Modifier.alignByBaseline(), color = RcTheme.colors.text)
        }
        RcSlider(
            value = steps.indexOf(strength).coerceAtLeast(0).toFloat(),
            onChange = { step(it).let { chosen -> if (chosen != strength) onChoose(chosen) } },
            range = 0f..steps.lastIndex.toFloat(),
            label = "Strength",
            modifier = Modifier.testTag("hub-strength"),
            step = 1f,
            ticks = steps.mapIndexed { index, value -> RcTick(index.toFloat(), if (index == steps.lastIndex) "$value+" else "$value") },
            valueText = { step(it).let { chosen -> "$chosen, ${HubCopy.strengthCaption(chosen, rating)}" } },
        )
        Hint(caption, Modifier.padding(top = RcSpacing.s6).clearAndSetSemantics {})
    }
}

private fun bold(text: String): AnnotatedString =
    buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(text) } }

// Around the choices

/** "You have a game in progress vs martin_k." with a real button: this is what the person most likely came for. */
@Composable
private fun HubNote(text: String, action: String, onAction: () -> Unit, modifier: Modifier = Modifier) =
    RcCard(modifier.fillMaxWidth(), padding = RcSpacing.cardPaddingCompact) {
        if (isLargeText()) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
                RcButton(action, onAction, Modifier.fillMaxWidth())
            }
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
                RcText(text, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = RcTheme.colors.text)
                RcButton(action, onAction)
            }
        }
    }

/** A phone has no large board here: this card shows what the game starts from. */
@Composable
private fun StartCard(state: HubState) {
    val colors = RcTheme.colors
    val preview = state.preview
    val board = @Composable {
        RcMiniBoard(preview.fen, "", Modifier.clearAndSetSemantics {}, orientation = state.selection.color.previewSide, size = START_BOARD)
    }
    val words = @Composable { place: Modifier ->
        Column(place, Arrangement.spacedBy(RcSpacing.s2)) {
            RcOverline("Starting Position", heading = false)
            RcText(preview.name, RcTextRole.ButtonAuth, color = colors.text)
            RcText(preview.note, RcTextRole.Ui, color = colors.textSoft)
            RcText("${state.clock.poolLabel} · ${state.selection.color.sentence}", RcTextRole.Rating, color = colors.text)
        }
    }
    val card = Modifier
        .fillMaxWidth()
        .testTag("hub-start-card")
        .background(colors.surface)
        .border(RcStroke.hairline, colors.border)
        .padding(RcSpacing.s8)
        .semantics(mergeDescendants = true) {}
    if (isLargeText()) {
        Column(card, Arrangement.spacedBy(RcSpacing.s12)) {
            board()
            words(Modifier.fillMaxWidth())
        }
    } else {
        Row(card, Arrangement.spacedBy(RcSpacing.s12), Alignment.CenterVertically) {
            board()
            words(Modifier.weight(1f))
        }
    }
}

private val START_BOARD = 96.dp
