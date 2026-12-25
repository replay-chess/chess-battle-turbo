package tech.playchess.replaychess.feature.learn.lesson

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.Lesson
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcStars
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.ImmersivePage
import tech.playchess.replaychess.feature.learn.support.LearnActions
import tech.playchess.replaychess.feature.learn.support.LearnColumn

/** What can be done after a lesson. */
internal class LessonCompleteActions(
    val close: () -> Unit = {},
    val next: (String) -> Unit = {},
    val replay: () -> Unit = {},
    val playItOut: (position: String) -> Unit = {},
    val backToLessons: () -> Unit = {},
)

/** LN7: the lesson is over. */
@Composable
internal fun LessonCompletePage(finish: LessonFinish, showsPractice: Boolean, actions: LessonCompleteActions) {
    ImmersivePage(
        LessonWords.short(finish.lesson.title),
        actions.close,
        bottom = { window -> if (!window.isWide(WIDE)) LearnActions(insets = true) { Main(finish, actions) } },
    ) { window ->
        LearnColumn {
            if (window.isWide(WIDE)) {
                Centred(1_000.dp) {
                    Row(Modifier.padding(RcSpacing.s24).navigationBarsPadding(), Arrangement.spacedBy(RcSpacing.s40)) {
                        FinalBoard(finish.lesson, Modifier.width(minOf(440.dp, window.width * 0.45f)))
                        Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s24)) {
                            Words(finish, isCentred = false)
                            Main(finish, actions)
                            More(finish, showsPractice, actions, isCentred = false)
                        }
                    }
                }
            } else {
                Column(
                    Modifier.fillMaxWidth().padding(RcSpacing.screenMargin),
                    Arrangement.spacedBy(RcSpacing.s24),
                    Alignment.CenterHorizontally,
                ) {
                    FinalBoard(finish.lesson, Modifier.width((window.height * 0.34f).coerceIn(160.dp, 280.dp)))
                    Words(finish, isCentred = true)
                    More(finish, showsPractice, actions, isCentred = true)
                }
            }
        }
    }
}

@Composable
private fun FinalBoard(lesson: Lesson, modifier: Modifier) {
    Column(modifier, Arrangement.spacedBy(RcSpacing.s8), Alignment.CenterHorizontally) {
        val last = lesson.steps.lastOrNull()
        RcBoardPicture(
            BoardModel(last?.fen ?: lesson.startFen, lesson.orient, last?.uci?.let(UciMove::parse)),
            LessonWords.finalBoard(lesson),
            Modifier.fillMaxWidth(),
        )
        RcText(LessonWords.ending(lesson), RcTextRole.Rating, color = RcTheme.colors.textSoft)
    }
}

@Composable
private fun Words(finish: LessonFinish, isCentred: Boolean) {
    val soft = RcTheme.colors.textSoft
    val align = if (isCentred) TextAlign.Center else TextAlign.Start
    Column(
        Modifier.widthIn(max = 480.dp),
        Arrangement.spacedBy(RcSpacing.s12),
        if (isCentred) Alignment.CenterHorizontally else Alignment.Start,
    ) {
        RcOverline(finish.eyebrow, heading = false)
        RcStars(finish.stars, Modifier.testTag("complete-stars"), size = 44.dp, animate = true)
        RcText("Lesson complete", RcTextRole.EmptyPage, Modifier.semantics { heading() }, textAlign = align)
        RcText(finish.sentence, RcTextRole.Body, Modifier.testTag("complete-sentence"), textAlign = align)
        finish.bestLine?.let { RcText(it, RcTextRole.Rating, color = soft) }
        finish.milestone?.let { RcTag(it, tone = RcTone.Good, style = RcTagStyle.Medium) }
        if (finish.saved == null) {
            RcText("Saved on this phone. We’ll sync it when you’re back online.", RcTextRole.Ui, color = soft, textAlign = align)
        }
        if (finish.isLastOfLegend) {
            RcText("You finished every ${finish.lesson.legend.short} lesson.", RcTextRole.Body, color = soft, textAlign = align)
        }
    }
}

/** The one thing to do next. */
@Composable
private fun Main(finish: LessonFinish, actions: LessonCompleteActions) {
    val modifier = Modifier.fillMaxWidth()
    val next = finish.saved?.next
    when {
        next != null ->
            RcButton("Next Lesson: ${next.title}", { actions.next(next.slug) }, modifier.testTag("complete-next"), size = RcButtonSize.Large)
        !finish.isPerfect ->
            RcButton(
                "Replay for 3 Stars",
                actions.replay,
                modifier.testTag("complete-replay"),
                size = RcButtonSize.Large,
                icon = RcIcon.Reload,
            )
        else -> RcButton("Back to Legend Lessons", actions.backToLessons, modifier.testTag("complete-back"), size = RcButtonSize.Large)
    }
}

/** The rest, without what the main button already says. */
@Composable
private fun More(finish: LessonFinish, showsPractice: Boolean, actions: LessonCompleteActions, isCentred: Boolean) {
    val hasNext = finish.saved?.next != null
    val playOn = finish.lesson.playItOut?.takeIf { showsPractice }
    val rows = buildList<@Composable (last: Boolean) -> Unit> {
        if (hasNext && !finish.isPerfect) add { RcSettingsRow("Replay for 3 Stars", actions.replay, icon = RcIcon.Reload, last = it) }
        if (playOn != null) {
            add {
                RcSettingsRow(
                    "Play It Out from Move ${playOn.fromMove} vs the Engine",
                    { actions.playItOut(playOn.positionSlug) },
                    Modifier.testTag("complete-play-on"),
                    icon = RcIcon.TabPlay,
                    last = it,
                )
            }
        }
        if (hasNext || !finish.isPerfect) {
            add { RcSettingsRow("Back to Legend Lessons", actions.backToLessons, icon = RcIcon.TabLearn, last = it) }
        }
    }
    if (rows.isEmpty()) return
    RcCard(Modifier.widthIn(max = if (isCentred) 480.dp else 640.dp), padding = 0.dp) {
        rows.forEachIndexed { index, row -> row(index == rows.lastIndex) }
    }
}

private val WIDE = 700.dp
