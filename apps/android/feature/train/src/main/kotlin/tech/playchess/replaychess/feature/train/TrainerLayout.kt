package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.GradePreviews
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.roundToInt

/** Room for a trainer in this window (07 section 7.1): the board as large as it can be, with a readable sheet under it. */
@Immutable
internal data class TrainerRoom(
    val width: Dp,
    val height: Dp,
    /** Of [height], under the navigation bar of the phone. */
    val covered: Dp = 0.dp,
) {
    /** Two columns: a tablet, an unfolded phone, a phone on its side. */
    val isWide: Boolean get() = width >= TwoColumnsFrom || (width > height && width >= LeastColumns)

    /** A phone on its side: the board takes the whole height, everything else goes beside it. */
    val isLow: Boolean get() = isWide && height < LowHeight

    /** Under 620 the line under the board goes and the grades come first. */
    val isShort: Boolean get() = !isWide && height <= RcSize.compactStageHeight
    val gradesFirst: Boolean get() = isShort || height < LeastSheet * 2

    /** Half a phone, in a split screen: no room for a sheet, so the page scrolls as one. */
    val isTiny: Boolean get() = !isWide && height - ShortStatus - board - RcSize.controlBar < LeastSheet / 2

    val board: Dp
        get() {
            val open = height - covered - RcSpacing.s16 * 2
            if (isLow) return minOf(open, width / 2)
            if (isWide) return minOf(open - RcSpacing.s12 - RcSize.touchTarget, width * 0.56f, RcSize.maxBoardPlay).coerceAtLeast(RcSize.minBoard)
            val above = if (isShort) ShortStatus else Status + GameLine
            return minOf(width - RcSpacing.screenMargin * 2, height - above - RcSize.controlBar - LeastSheet).coerceAtLeast(RcSize.minBoard)
        }

    companion object {
        val Status = 56.dp
        val ShortStatus = 44.dp
        val GameLine = 36.dp
        private val LeastSheet = 176.dp
        private val LeastColumns = 480.dp
        private val LowHeight = 480.dp
    }
}

/** Status, board, a line, a sheet that scrolls, a bar. Both trainers have it. */
@Composable
internal fun TrainerLayout(
    topBar: @Composable () -> Unit,
    status: @Composable (TrainerRoom) -> Unit,
    stage: @Composable (Modifier) -> Unit,
    line: (@Composable () -> Unit)?,
    sheet: @Composable ColumnScope.(TrainerRoom) -> Unit,
    bar: (@Composable () -> Unit)?,
    /** Another item: the sheet starts at its top again. */
    sheetKey: Any?,
    /** The grades wait in the sheet: where the whole page scrolls, it moves to them. */
    asksForGrade: Boolean = false,
) {
    val colors = RcTheme.colors
    Column(
        Modifier.fillMaxSize().background(colors.bg).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
    ) {
        topBar()
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val room = TrainerRoom(maxWidth, maxHeight, WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding())
            // With little height, or large text, what stands above the sheet scrolls with it.
            val headScrolls = room.isLow || (room.isWide && isLargeText)
            val sheetScroll: @Composable (Modifier) -> Unit = { modifier ->
                key(sheetKey) {
                    Column(
                        modifier
                            .fillMaxWidth()
                            .background(colors.surface)
                            .verticalScroll(rememberScrollState())
                            .then(if (bar == null) Modifier.navigationBarsPadding() else Modifier)
                            .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
                        verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                    ) {
                        if (headScrolls) status(room)
                        if (room.isLow) line?.invoke()
                        sheet(room)
                    }
                }
            }
            when {
                room.isWide -> Row(Modifier.fillMaxSize()) {
                    Column(
                        Modifier.padding(RcSpacing.s16).fillMaxHeight(),
                        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                    ) {
                        stage(Modifier.size(room.board))
                        if (line != null && !room.isLow) Box(Modifier.width(room.board).heightIn(min = RcSize.touchTarget)) { line() }
                    }
                    Column(Modifier.weight(1f).fillMaxHeight().background(colors.surface).rcEdges(colors.border, left = true)) {
                        if (!headScrolls) {
                            Box(Modifier.padding(RcSpacing.s16)) { status(room) }
                            RcDivider()
                        }
                        sheetScroll(Modifier.weight(1f))
                        bar?.invoke()
                    }
                }
                // Very large text, or a very small window, needs the whole page: only the bar stays.
                isLargeText || room.isTiny -> Column(Modifier.fillMaxSize()) {
                    key(sheetKey) {
                        val page = rememberScrollState()
                        var sheetTop by remember { mutableIntStateOf(0) }
                        val jumps = RcTheme.reduceMotion
                        LaunchedEffect(asksForGrade) {
                            if (!asksForGrade) return@LaunchedEffect
                            if (jumps) page.scrollTo(sheetTop) else page.animateScrollTo(sheetTop)
                        }
                        Column(
                            Modifier.weight(1f).verticalScroll(page),
                            verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Box(Modifier.padding(horizontal = RcSpacing.screenMargin)) { status(room) }
                            stage(Modifier.size(room.board))
                            if (line != null) Box(Modifier.padding(horizontal = RcSpacing.screenMargin)) { line() }
                            Column(
                                Modifier
                                    .onPlaced { sheetTop = it.positionInParent().y.roundToInt() }
                                    .fillMaxWidth()
                                    .background(colors.surface)
                                    .then(if (bar == null) Modifier.navigationBarsPadding() else Modifier)
                                    .padding(RcSpacing.screenMargin),
                                verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                            ) { sheet(room) }
                        }
                    }
                    bar?.invoke()
                }
                else -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = if (room.isShort) TrainerRoom.ShortStatus else TrainerRoom.Status)
                            .padding(horizontal = RcSpacing.screenMargin)
                            .padding(bottom = RcSpacing.s6),
                        contentAlignment = Alignment.CenterStart,
                    ) { status(room) }
                    stage(Modifier.size(room.board))
                    if (room.isShort) {
                        Spacer(Modifier.height(RcSpacing.s8))
                    } else {
                        Box(
                            Modifier.fillMaxWidth().height(TrainerRoom.GameLine).padding(horizontal = RcSpacing.screenMargin),
                            contentAlignment = Alignment.CenterStart,
                        ) { line?.invoke() }
                    }
                    RcDivider()
                    sheetScroll(Modifier.weight(1f))
                    bar?.invoke()
                }
            }
        }
    }
}

/** The bar of a trainer: 56 high on the surface colour, higher when large text puts its buttons in a column. */
@Composable
internal fun TrainerBar(content: @Composable () -> Unit) = Box(
    Modifier
        .fillMaxWidth()
        .background(RcTheme.colors.surface)
        .rcEdges(RcTheme.colors.border, top = true)
        .navigationBarsPadding()
        .heightIn(min = RcSize.controlBar)
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s4),
    contentAlignment = Alignment.Center,
) { content() }

/** The big line above the board: 20, medium. It is read out when it changes. */
@Composable
internal fun TrainerStatus(text: String, color: Color, modifier: Modifier = Modifier) = BasicText(
    text,
    modifier.testTag("trainer-status").semantics { liveRegion = LiveRegionMode.Polite },
    style = RcTheme.type.uiStrong.copy(fontSize = 20.sp, color = color),
    maxLines = if (isLargeText) Int.MAX_VALUE else 1,
    overflow = TextOverflow.Ellipsis,
    // "Watch the last move…" beside the rating on a small phone.
    autoSize = if (isLargeText) null else TextAutoSize.StepBased(minFontSize = 13.sp, maxFontSize = 20.sp, stepSize = 1.sp),
)

/** What the coach says about the move: a round C, the words, "Verified" when the engine checked them. */
@Composable
internal fun CoachNote(text: String, tone: RcTone = RcTone.Neutral, isVerified: Boolean = false) {
    val colors = RcTheme.colors
    val (fill, border) = when (tone) {
        RcTone.Good -> colors.reviewGoodFill to colors.reviewGoodBorder
        RcTone.Bad -> colors.reviewBadFill to colors.reviewBadBorder
        else -> colors.bg to colors.border
    }
    Row(
        Modifier
            .fillMaxWidth()
            .background(fill)
            .border(RcStroke.hairline, border)
            .padding(RcSpacing.sheetGap)
            .testTag("trainer-note")
            .clearAndSetSemantics { contentDescription = "Coach: $text${if (isVerified) " Verified." else ""}" },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        Box(Modifier.size(RcSize.avatarXS).background(colors.accent, CircleShape), contentAlignment = Alignment.Center) {
            RcChromeFontScale { RcText("C", RcTextRole.UiStrong, color = colors.onAccent) }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(text, RcTextRole.Body, color = colors.text)
            if (isVerified) RcTag("Verified", tone = RcTone.Good, icon = RcIcon.StatusGood)
        }
    }
}

/** "How well did you know it?": Again, Hard, Good, Easy, each with the time until the item comes back (07 section 8.1). */
@Composable
internal fun GradeBar(
    previews: GradePreviews?,
    suggested: Grade,
    note: String,
    columns: Int,
    enabled: Boolean,
    onGrade: (Grade) -> Unit,
) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline("How well did you know it?")
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
        Grade.entries.chunked(if (isLargeText) 1 else columns).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                row.forEach { grade ->
                    GradeButton(
                        grade,
                        previews?.get(grade)?.label,
                        isSuggested = grade == suggested,
                        isPractice = previews == null,
                        enabled,
                        { onGrade(grade) },
                        Modifier.weight(1f),
                    )
                }
            }
        }
    }
    if (note.isNotEmpty()) RcText(note, RcTextRole.Caption, color = RcTheme.colors.textSoft)
}

@Composable
private fun GradeButton(
    grade: Grade,
    label: String?,
    isSuggested: Boolean,
    isPractice: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier,
) {
    val colors = RcTheme.colors
    val ink = if (isSuggested) colors.onAccent else colors.text
    Column(
        modifier
            .heightIn(min = 56.dp)
            .background(if (isSuggested) colors.accent else colors.surface)
            .border(RcStroke.hairline, if (isSuggested) colors.accent else colors.borderStrong)
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag("grade-${grade.key}")
            .clearAndSetSemantics {
                contentDescription = grade.spoken(label, isSuggested, isPractice)
                role = Role.Button
                if (enabled) {
                    onClick {
                        onClick()
                        true
                    }
                } else {
                    disabled()
                }
            }
            .padding(RcSpacing.s6),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s2, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        RcText(grade.name, RcTextRole.Button, color = ink)
        if (label != null && label.any(Char::isDigit)) RcText(label, RcTextRole.Rating, color = ink)
    }
}

/** "Good, next review in 4 days, suggested" */
internal fun Grade.spoken(label: String?, isSuggested: Boolean, isPractice: Boolean): String {
    if (isPractice) return "$name, practice: no schedule change"
    val next = label?.let { ", next review in ${it.replace("< ", "under ")}" }.orEmpty()
    return name + next + if (isSuggested) ", suggested" else ""
}

/** What the bar says while the sheet waits for a grade. */
@Composable
internal fun BarHint(text: String) = RcText(text, RcTextRole.Overline, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)

/** The end of a session on the sheet (07 section 7.9). [DoneBar] has the way on. */
@Composable
internal fun DoneBlock(
    text: String,
    isSaving: Boolean,
    isShort: Boolean,
    note: String? = null,
    isRestarting: Boolean = false,
    onAgain: (() -> Unit)? = null,
) = Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    val colors = RcTheme.colors
    if (!isShort) RcArtImage(RcArt.SessionDone, Modifier.align(Alignment.CenterHorizontally))
    RcBanner(text, tone = RcBannerTone.Good)
    if (isSaving) RcText("Saving your results…", RcTextRole.Ui, color = colors.textSoft)
    if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft)
    if (onAgain != null) {
        RcButton("Start Again", onAgain, Modifier.fillMaxWidth(), RcButtonVariant.Secondary, RcButtonSize.Large, loading = isRestarting)
    }
}

/** On the bar, so that it is on the screen at every size. */
@Composable
internal fun DoneBar(isEnding: Boolean, onSummary: () -> Unit) = TrainerBar {
    RcButton(
        "See Session Summary",
        onSummary,
        Modifier.fillMaxWidth().testTag("runner-summary"),
        size = RcButtonSize.Large,
        loading = isEnding,
    )
}

/** The answers are on their way, a few seconds at most. */
@Composable
internal fun EndingBar() = TrainerBar {
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
        RcSpinner(size = 16.dp)
        BarHint("Saving your answers")
    }
}

/** The theme and where the item is from, in small capitals. */
@Composable
internal fun TrainerSource(text: String, modifier: Modifier = Modifier) = RcText(
    text.uppercase(),
    RcTextRole.Axis,
    modifier.semantics { contentDescription = text },
    color = RcTheme.colors.textSoft,
    maxLines = if (isLargeText) Int.MAX_VALUE else 2,
)

/** The board of a session that is over. */
internal const val RESTING = RcOpacity.disabled
