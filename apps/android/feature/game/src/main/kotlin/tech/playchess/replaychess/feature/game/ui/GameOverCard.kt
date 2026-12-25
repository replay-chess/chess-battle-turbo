package tech.playchess.replaychess.feature.game.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.game.RcControl
import tech.playchess.replaychess.core.board.game.RcResultCard
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameArena
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.LegendGame
import tech.playchess.replaychess.core.data.model.LegendSummary
import tech.playchess.replaychess.core.data.model.RowMark
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcNote
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.feature.game.copy.ArenaCopy
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.LegendCopy
import tech.playchess.replaychess.feature.game.model.GameOverModel
import tech.playchess.replaychess.feature.game.model.GameStage

/**
 * The end of a game: the result, what the review says, and the way to the next game.
 *
 * @param fills false: it is as high as what it says, up to the height it may take
 * @param leave runs what a button opens. In a sheet the sheet has to close first
 */
@Composable
internal fun GameOverCard(
    stage: GameStage,
    view: GameViewState,
    modifier: Modifier = Modifier,
    fills: Boolean = true,
    leave: (() -> Unit) -> Unit = { it() },
) {
    val result = stage.result(view) ?: return
    val navigator = LocalNavigator.current
    Column(modifier.testTag("game-over")) {
        GameOffers(stage, view)
        stage.message(view)?.let { GameMessage(it, stage::dismissMessage) }
        val review = stage.overModel.primary.takeIf { stage.canHaveReview && !stage.isSavedOffline }
        RcResultCard(
            result.outcome,
            result.title,
            Modifier.weight(1f, fill = fills),
            method = result.method,
            rating = stage.ratingLine,
            primary = review?.let {
                val isReady = it !is GameOverModel.Primary.Analysing
                RcAction(GameOverModel.button(it, stage.hasCoach), enabled = isReady) { leave { navigator.push(stage.reviewRoute) } }
            },
            actions = nextGames(stage, view, leave),
        ) { Slots(stage, leave) }
    }
}

private val GameStage.isAborted: Boolean get() = state.result?.method == EndMethod.Aborted

/** In the order of the design: tournament, accuracy, coach, legend. */
@Composable
private fun Slots(stage: GameStage, leave: (() -> Unit) -> Unit) {
    if (stage.mySide == null) return
    val colors = RcTheme.colors
    val legend = stage.legend
    stage.state.tournament?.let { RcText(arenaLine(stage, it), RcTextRole.UiStrong, color = colors.text) }
    if (!stage.isOnServer) RcNote("This game was only on this phone. It is not in your games, and there is no review of it.")
    if (stage.isSavedOffline && legend == null) RcNote("Saved on this phone. It goes to your games as soon as you’re back online.")
    if (stage.canHaveReview && !stage.isSavedOffline) ReviewSlots(stage.overModel)
    if (stage.canHaveReview && stage.overModel.primary == null && stage.plies < GameOverModel.MINIMUM_PLIES && legend == null) {
        RcText("Too short to review.", RcTextRole.Body, color = colors.textSoft)
    }
    if (legend != null && !stage.isAborted) Teaser(stage, legend)
    stage.comparison?.takeIf { !stage.isAborted }?.let { Comparison(it, stage.ref, leave) }
    stage.rematchNote?.let { RcText(it, RcTextRole.Ui, color = colors.textSoft) }
    (stage.device?.createError?.let(GameCopy::createError) ?: stage.challengeError)?.let { RcNote(it, tone = RcBannerTone.Bad) }
    if (legend != null) LegendLinks(stage, legend, leave)
}

private fun arenaLine(stage: GameStage, arena: GameArena): String {
    val score = stage.live?.report?.tournament
    val me = stage.mySide
    return when {
        stage.isAborted -> ArenaCopy.ABORTED
        score != null && me != null -> ArenaCopy.result(score, me, stage.controller.now)
        stage.wasEndedRecently -> ArenaCopy.COUNTING
        else -> arena.name
    }
}

/** How far the analysis is, then what it found. */
@Composable
private fun ReviewSlots(model: GameOverModel) {
    val colors = RcTheme.colors
    when (val accuracy = model.accuracy) {
        is GameOverModel.Accuracy.Analysing -> Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(accuracy.line, RcTextRole.Ui, color = colors.textSoft)
            RcProgressBar(accuracy.share, "Analysing your game")
        }
        is GameOverModel.Accuracy.Done -> RcText(accuracy.line, RcTextRole.UiStrong, color = colors.text)
        is GameOverModel.Accuracy.Paused -> RcText(accuracy.line, RcTextRole.Ui, color = colors.textSoft)
        null -> Unit
    }
    model.coachLine?.let { line ->
        Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                RcOverline("Coach", heading = false)
                if (model.coachLineVerified) RcTag("Verified", tone = RcTone.Good, icon = RcIcon.Selected)
            }
            RcText(line, RcTextRole.Body, color = colors.text)
        }
    }
}

/** What the legend played here. */
@Composable
private fun Teaser(stage: GameStage, legend: LegendGame) {
    val colors = RcTheme.colors
    val copy = LegendCopy.teaser(stage.reveal, legend.heroName, stage.myMoves, stage.plies, stage.isSavedOffline)
    val head = copy.head
    Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        RcOverline("Coach review", heading = false)
        if (head == null) RcSkeleton(Modifier.size(220.dp, RcSpacing.s16)) else RcText(head, RcTextRole.UiStrong, color = colors.text)
        RcText(copy.body, RcTextRole.Body, color = colors.textSoft)
    }
}

/** The member's moves beside the legend's. */
@Composable
private fun Comparison(comparison: LegendSummary, ref: String, leave: (() -> Unit) -> Unit) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        RcDivider()
        RcOverline("Legend comparison")
        RcText(LegendCopy.comparison(comparison), RcTextRole.Body, color = colors.text)
        RcText(comparison.outcomeLine, RcTextRole.Ui, color = colors.textSoft)
        if (comparison.rows.isNotEmpty()) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                TableRow {
                    Cell("", RcTextRole.Overline, colors.textSoft, NUMBER_SHARE)
                    Cell("You", RcTextRole.Overline, colors.textSoft)
                    Cell(comparison.legendName, RcTextRole.Overline, colors.textSoft)
                }
                comparison.rows.forEach { row ->
                    TableRow {
                        Cell(row.n, RcTextRole.Move, colors.textSoft, NUMBER_SHARE)
                        Cell(row.yours, RcTextRole.Move, if (row.mark == RowMark.Split) colors.warn else colors.text)
                        Cell(row.legend, RcTextRole.Move, if (row.mark == RowMark.Match) colors.textSoft else colors.text)
                    }
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcButton(
                "Compare with ${comparison.legendName}",
                { leave { navigator.push(AppRoute.LegendCompare(ref)) } },
                variant = RcButtonVariant.Control,
                icon = RcIcon.Compare,
            )
            val path = comparison.replayHref
            val title = LegendCopy.replay(comparison)
            if (path != null && title != null) {
                RcButton(title, { leave { navigator.open(path) } }, variant = RcButtonVariant.Control)
            }
        }
    }
}

@Composable
private fun TableRow(cells: @Composable RowScope.() -> Unit) = Row(
    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
    content = cells,
)

@Composable
private fun RowScope.Cell(text: String, role: RcTextRole, color: Color, share: Float = 1f) =
    RcText(text, role, Modifier.weight(share), color = color)

private const val NUMBER_SHARE = 0.35f

/** Restart and the way back stand below the card's three buttons on the web; here they end the text. */
@Composable
private fun LegendLinks(stage: GameStage, legend: LegendGame, leave: (() -> Unit) -> Unit) {
    val navigator = LocalNavigator.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton(
            "Restart",
            { stage.playAgain(BotGameView.Creating.Restart) },
            variant = RcButtonVariant.Control,
            icon = RcIcon.Rematch,
            loading = stage.device?.creating == BotGameView.Creating.Restart,
        )
        val person = legend.legend
        if (stage.isAborted) return@FlowRow
        if (legend.entry == LegendEntry.Legend && person != null) {
            val back = { leave { navigator.leaveFor(AppRoute.Legend(person.slug)) } }
            RcButton("Back to ${person.short}", back, variant = RcButtonVariant.Control)
        } else {
            val back = { leave { navigator.leaveFor(AppRoute.Learn(LearnSection.Positions())) } }
            RcButton("All Positions", back, variant = RcButtonVariant.Control)
        }
    }
}

/** At most three. What is left out is in the menu of the review or in the text above. */
@Composable
private fun nextGames(stage: GameStage, view: GameViewState, leave: (() -> Unit) -> Unit): List<RcControl> {
    val navigator = LocalNavigator.current
    val state = stage.state
    val me = stage.mySide
    val isStale = view.result?.abortedBy == GameViewState.Result.Aborter.Stale
    fun open(sheet: GameStage.Sheet) = leave { stage.sheet = sheet }
    fun goOn(route: AppRoute) = leave { navigator.leaveFor(route) }

    val share = RcControl("Share", RcIcon.Share, spoken = "Share or Download This Game") { open(GameStage.Sheet.Share) }
    if (me == null) return listOf(RcControl("Watch Another Game", RcIcon.Spectate) { open(GameStage.Sheet.Watch) }, share)
    val newGame = RcControl("New Game", RcIcon.TabPlay) { goOn(stage.newGameRoute) }
    val rematch = RcControl(
        "Rematch",
        RcIcon.Rematch,
        loading = stage.device?.creating == BotGameView.Creating.Rematch,
        spoken = "Rematch, you play ${me.opposite.label}",
    ) { stage.playAgain(BotGameView.Creating.Rematch) }
    val legend = stage.legend
    return when {
        state.mode == GameMode.Tournament ->
            listOfNotNull(RcControl("Back to Tournament", RcIcon.Tournaments) { goOn(stage.newGameRoute) }, share.takeIf { !stage.isAborted })
        isStale && state.mode == GameMode.Friend -> {
            val again = RcControl("New Link", RcIcon.CopyLink, loading = stage.isChallenging) { stage.challengeAgain(isFreshLink = true) }
            listOfNotNull(again.takeIf { state.friendSide != me }, RcControl("Back to Play", RcIcon.TabPlay) { goOn(AppRoute.Play()) })
        }
        stage.isAborted && stage.isBot -> listOf(rematch, newGame)
        stage.isAborted && state.mode == GameMode.Online ->
            listOf(RcControl("Find Another Opponent", RcIcon.TabPlay) { goOn(stage.newGameRoute) })
        stage.isAborted -> listOf(newGame)
        legend != null -> {
            val next = (stage.reveal?.next ?: legend.next)?.let { next ->
                RcControl("Next", RcIcon.Forward, spoken = "Next Position: ${next.title}") {
                    goOn(AppRoute.LegendGame(next.slug, LegendEntry.Next))
                }
            }
            listOf(rematch, next ?: newGame, share)
        }
        stage.isBot -> listOf(rematch, newGame, share)
        state.rematch != null -> listOf(newGame, share)
        stage.canRematch -> listOf(RcControl("Rematch", RcIcon.Rematch, onClick = stage.controller::offerRematch), newGame, share)
        else -> {
            val challenge = RcControl(
                "Challenge",
                RcIcon.Rematch,
                loading = stage.isChallenging,
                spoken = "New Challenge with ${stage.seats.opponent}",
            ) { stage.challengeAgain() }
            listOf(challenge, newGame, share)
        }
    }
}
