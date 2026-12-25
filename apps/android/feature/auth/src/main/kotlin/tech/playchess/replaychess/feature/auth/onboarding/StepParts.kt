package tech.playchess.replaychess.feature.auth.onboarding

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingFrame
import tech.playchess.replaychess.core.designsystem.component.RcOnboardingTitle
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.auth.signin.isLargeText

/** The position below the words of a step. [label]: what TalkBack says instead of the picture. */
internal data class StepBoard(val model: BoardModel, val title: String, val label: String) {
    companion object {
        /** Kasparov against Topalov, Wijk aan Zee 1999: the first position that somebody plays here. */
        fun legend(title: String) = StepBoard(
            BoardModel("b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24"),
            title,
            "Kasparov vs Topalov 1999, after 23…Qd6. White to move.",
        )

        fun puzzle(fen: String): StepBoard {
            val isBlack = " b " in fen
            return StepBoard(
                BoardModel(fen, if (isBlack) Side.BLACK else Side.WHITE),
                "A puzzle at your level",
                "A puzzle at your level. ${if (isBlack) "Black" else "White"} to move.",
            )
        }
    }
}

/** One step: the bar, its words, a board or a picture where there is room for one, and its buttons below. */
@Composable
internal fun StepPage(
    step: OnboardingStep,
    onBack: (() -> Unit)?,
    onSignOut: () -> Unit,
    footer: @Composable ColumnScope.() -> Unit,
    board: StepBoard? = null,
    art: RcArt? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    var frame by remember { mutableIntStateOf(0) }
    var words by remember { mutableIntStateOf(0) }
    var width by remember { mutableIntStateOf(0) }
    var buttons by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val bottomInset = with(density) { WindowInsets.safeDrawing.getBottom(this).toDp() }
    RcOnboardingFrame(
        label = step.label,
        modifier = Modifier
            .semantics { paneTitle = step.label }
            .background(RcTheme.colors.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))
            .onSizeChanged { frame = it.height },
        step = step.part,
        onBack = onBack,
        onSignOut = onSignOut,
        footer = {
            Column(
                Modifier.fillMaxWidth().onSizeChanged { buttons = it.height },
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
                horizontalAlignment = Alignment.CenterHorizontally,
                content = footer,
            )
        },
    ) {
        Column(
            Modifier.fillMaxWidth().onSizeChanged {
                words = it.height
                width = it.width
            },
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
            content = content,
        )
        if ((board != null || art != null) && frame > 0 && words > 0) {
            // As wide as the words, or what is left of the height. Below 220 a board says nothing.
            val left = with(density) { (frame - words - buttons).toDp() } - Around - bottomInset
            val side = min(with(density) { width.toDp() }, left)
            when {
                board != null && side >= RcSize.minBoard -> BoardBelow(board, Modifier.size(side))
                art != null && left + BoardTitle >= SMALLEST_ART ->
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { RcArtImage(art, size = left + BoardTitle) }
            }
        }
    }
}

/** The line below a board. */
private val BoardTitle = 32.dp

/** The bar, the progress, the margins of the page and of the buttons, and the line below the board. */
private val Around = RcSize.topBar + 3.dp + 18.dp + RcSpacing.s12 * 2 + RcSpacing.s16 + RcSpacing.s8 * 2 + BoardTitle

private val SMALLEST_ART = 112.dp

/** The question of a step with its picture beside it. Large letters need the whole width. */
@Composable
internal fun StepTitle(title: String, body: String, art: RcArt) {
    if (isLargeText) {
        RcOnboardingTitle(title, body = body)
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            RcOnboardingTitle(title, Modifier.weight(1f), body = body)
            RcArtImage(art, size = 96.dp)
        }
    }
}

@Composable
private fun BoardBelow(board: StepBoard, modifier: Modifier) = Column(
    Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    RcBoardPicture(board.model, board.label, modifier)
    RcText(board.title, RcTextRole.Overline, Modifier.clearAndSetSemantics { }, color = RcTheme.colors.textSoft, textAlign = TextAlign.Center)
}

/** A heading inside a step and what stands below it. */
@Composable
internal fun StepSection(title: String, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth(),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
) {
    RcOverline(title)
    content()
}

internal enum class NoteKind { Bad, Good, Wait }

/** A sentence with an icon below the control it belongs to. */
@Composable
internal fun StepNote(text: String, modifier: Modifier = Modifier, kind: NoteKind = NoteKind.Bad) = StepNote(AnnotatedString(text), modifier, kind)

@Composable
internal fun StepNote(text: AnnotatedString, modifier: Modifier = Modifier, kind: NoteKind = NoteKind.Bad) {
    val colors = RcTheme.colors
    val color = if (kind == NoteKind.Bad) colors.bad else colors.text
    Row(
        modifier
            .fillMaxWidth()
            .then(if (kind == NoteKind.Good) Modifier.background(colors.fill).padding(RcSpacing.sheetGap) else Modifier)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        LineIcon {
            when (kind) {
                NoteKind.Bad -> RcIconImage(RcIcon.StatusWarn, size = RcSize.iconControl, tint = color)
                NoteKind.Good -> RcIconImage(RcIcon.Selected, size = RcSize.iconControl, tint = color)
                NoteKind.Wait -> RcSpinner()
            }
        }
        RcText(text, RcTextRole.Ui, Modifier.weight(1f), color = color)
    }
}

/** An icon beside the first line of a text of 13 or 14, also when the letters are larger. */
@Composable
internal fun LineIcon(content: @Composable () -> Unit) = Box(
    Modifier.height(20.dp * LocalDensity.current.fontScale).size(RcSize.iconControl),
    contentAlignment = Alignment.Center,
) { content() }

/** A sentence in a box of its own, with an icon. */
@Composable
internal fun StepBox(icon: RcIcon, text: AnnotatedString) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .background(colors.surface)
            .border(RcStroke.hairline, colors.border)
            .padding(RcSpacing.s12)
            .semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
    ) {
        LineIcon { RcIconImage(icon, size = RcSize.iconControl, tint = colors.text) }
        RcText(text, RcTextRole.ButtonSecondary, Modifier.weight(1f), color = colors.text)
    }
}

/** A row between two lines: "01 Link Chess.com or Lichess 30 s". */
@Composable
internal fun StepRow(number: String, title: String, note: String, isFirst: Boolean) {
    val colors = RcTheme.colors
    Row(
        Modifier
            .fillMaxWidth()
            .rcEdges(colors.border, top = isFirst, bottom = true)
            .padding(vertical = RcSpacing.sheetGap)
            .semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        RcText(number, RcTextRole.Overline, Modifier.alignByBaseline().clearAndSetSemantics { }, color = colors.textSoft)
        RcText(title, RcTextRole.ButtonSecondary, Modifier.alignByBaseline().weight(1f), color = colors.text)
        if (note.isNotEmpty()) RcText(note, RcTextRole.Overline, Modifier.alignByBaseline(), color = colors.textSoft)
    }
}
