package tech.playchess.replaychess.feature.settings.support

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.settings.ui.PageTitle
import tech.playchess.replaychess.feature.settings.ui.PartTitle
import tech.playchess.replaychess.feature.settings.ui.RowBox
import tech.playchess.replaychess.feature.settings.ui.SettingsPage
import tech.playchess.replaychess.feature.settings.ui.edgeToEdge
import tech.playchess.replaychess.feature.settings.ui.rowLine

private enum class GradingTab(val title: String) {
    Labels("Move Labels"),
    Accuracy("Accuracy"),
    Weakness("Weakness Profile"),
    Coach("Verified Coach"),
}

/** What each badge means, how accuracy is worked out, and how the weakness profile and the coach are made. */
@Composable
internal fun HowWeGradeScreen() = SettingsPage("How We Grade", Modifier.testTag("how-we-grade"), gap = RcSpacing.s16) {
    var tab by rememberSaveable { mutableStateOf(GradingTab.Labels) }
    PageTitle("How We Grade")
    RcText(
        "The formulas behind every badge, accuracy score and coach sentence, published so you can check them.", RcTextRole.Body,
        color = RcTheme.colors.textSoft,
    )
    RcTabs(GradingTab.entries.map { RcOption(it, it.title) }, tab, { tab = it }, Modifier.edgeToEdge(RcSpacing.screenMargin))
    when (tab) {
        GradingTab.Labels -> Labels()
        GradingTab.Accuracy -> {
            Formula("Winning chances", GradingText.WIN_FORMULA, GradingText.WIN_NOTE)
            Formula("Accuracy of a move", GradingText.MOVE_FORMULA, GradingText.MOVE_NOTE)
            Part("Accuracy of a game", listOf(GradingText.GAME_ACCURACY))
            Part("Why analysis sometimes stops", GradingText.failures)
        }
        GradingTab.Weakness -> {
            Paragraphs(listOf(GradingText.WEAKNESS_INTRO))
            GradingText.weakness.forEach { (title, texts) -> Part(title, texts) }
        }
        GradingTab.Coach -> Paragraphs(GradingText.coach)
    }
    RcText(GradingText.ENGINE, RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Labels() {
    Paragraphs(listOf(GradingText.LABELS_INTRO))
    RowBox {
        GradingText.labels.forEach { (grade, text) ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .rowLine(last = grade == GradingText.labels.last().first)
                    .padding(RcSpacing.s12)
                    .semantics(mergeDescendants = true) {},
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            ) {
                RcGradeBadge(grade, size = 28.dp, description = null)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                    RcText(grade.label, RcTextRole.Button, color = RcTheme.colors.text)
                    RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
                }
            }
        }
    }
    RcText("Opening evaluations from the Lichess open database, CC0.", RcTextRole.Ui, color = RcTheme.colors.textSoft)
}

@Composable
private fun Formula(title: String, formula: String, note: String) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    PartTitle(title)
    // The note says it in words.
    RcText(
        formula, RcTextRole.MoveReview,
        Modifier.fillMaxWidth().background(RcTheme.colors.fill).padding(RcSpacing.s12).clearAndSetSemantics {}, color = RcTheme.colors.text,
    )
    Paragraphs(listOf(note))
}

@Composable
private fun Part(title: String, texts: List<String>) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    PartTitle(title)
    Paragraphs(texts)
}

@Composable
private fun Paragraphs(texts: List<String>) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    texts.forEach { RcText(it, RcTextRole.Body, color = RcTheme.colors.text) }
}
