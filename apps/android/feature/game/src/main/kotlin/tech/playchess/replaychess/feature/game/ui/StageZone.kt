package tech.playchess.replaychess.feature.game.ui

import android.text.format.DateFormat
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.game.RcGameZone
import tech.playchess.replaychess.core.board.game.RcStatusLine
import tech.playchess.replaychess.core.board.game.RcStudyZone
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.GameArena
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonRow
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameToastKind
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.game.RestartStage
import tech.playchess.replaychess.core.realtime.game.restartStage
import tech.playchess.replaychess.core.realtime.wire.moveList
import tech.playchess.replaychess.feature.game.copy.ArenaCopy
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.LegendCopy
import tech.playchess.replaychess.feature.game.model.GameOverModel
import tech.playchess.replaychess.feature.game.model.GameStage
import java.util.Date

/**
 * The place under the moves that explains the moment: a message, one line of help, and the card of a special state.
 *
 * @param isCompact a short screen: the board needs the room more than the words do
 */
@Composable
internal fun StageZone(stage: GameStage, game: ClientGame, view: GameViewState, isCompact: Boolean) {
    val navigator = LocalNavigator.current
    val message = stage.message(view)
    Column(
        Modifier.fillMaxWidth().padding(vertical = RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val arena = game.state.tournament
        if (arena != null && stage.mySide != null && view.zone != GameViewState.Zone.Result) {
            ArenaStrip(arena, stage) { navigator.push(AppRoute.Tournament(arena.slug, ArenaView.Standings)) }
        }
        val status = view.status
        val line = status?.let { GameCopy.status(it, game.state.fen) }
        val isCheck = status == GameViewState.Status.Check
        val reduce = RcTheme.reduceMotion
        AnimatedContent(
            message,
            transitionSpec = {
                fadeIn(RcMotion.fade.spec(reduce)) togetherWith fadeOut(RcMotion.fade.spec(reduce)) using
                    SizeTransform(clip = false) { _, _ -> snap() }
            },
            contentAlignment = Alignment.TopCenter,
            label = "message",
        ) { shown ->
            if (shown != null) GameMessage(shown, stage::dismissMessage) else if (line != null && !isCheck) RcStatusLine(line)
        }
        if (line != null && isCheck) RcStatusLine(line, isUrgent = true)
        Zone(stage, game, view, isCompact)
    }
}

/** A message with a button that takes it away. */
@Composable
internal fun GameMessage(message: GameStage.Message, onClose: () -> Unit) {
    val tone = when (message.kind) {
        GameToastKind.Good -> RcBannerTone.Good
        GameToastKind.Warn -> RcBannerTone.Warn
        GameToastKind.Info -> RcBannerTone.Info
        GameToastKind.Bad -> RcBannerTone.Bad
    }
    RcBanner(message.text, Modifier.testTag("game-message"), tone, onClose = onClose)
}

@Composable
private fun Zone(stage: GameStage, game: ClientGame, view: GameViewState, isCompact: Boolean) {
    when (view.zone) {
        GameViewState.Zone.None, GameViewState.Zone.Viewing, GameViewState.Zone.Loading, GameViewState.Zone.Result -> Unit
        GameViewState.Zone.Waiting -> Waiting(stage, game, view)
        GameViewState.Zone.Study -> Study(stage, game, isCompact)
        GameViewState.Zone.Abort -> FirstMove(stage, game, view)
        GameViewState.Zone.Reconnect -> Reconnect(stage, game)
        GameViewState.Zone.Disconnected -> RcGameZone(
            GameCopy.Zone.AWAY_TITLE,
            note = GameCopy.Zone.awayNote(isTheirMove = game.state.turn != stage.mySide),
            until = view.countdown?.let { stage.until(it.endsAt) },
        )
        GameViewState.Zone.Error -> RcGameZone(GameCopy.Zone.ERROR_TITLE, note = GameCopy.Zone.ERROR_NOTE, action = reload(stage))
        GameViewState.Zone.Ended -> Ended(stage, view, isCompact)
        GameViewState.Zone.Spectator -> RcStatusLine("${maxOf(1, game.state.spectators)} watching · ${GameCopy.Zone.WATCHING_NOTE}")
        GameViewState.Zone.Coach -> Coach(stage, game)
    }
}

@Composable
private fun reload(stage: GameStage): RcAction {
    val scope = rememberCoroutineScope()
    var isLoading by remember { mutableStateOf(false) }
    return RcAction("Reload Game", icon = RcIcon.Reload, loading = isLoading) {
        scope.launch {
            isLoading = true
            try {
                stage.controller.reload()
            } finally {
                isLoading = false
            }
        }
    }
}

@Composable
private fun Waiting(stage: GameStage, game: ClientGame, view: GameViewState) {
    val opponent = stage.seats.opponent
    if (game.state.mode == GameMode.Friend && view.opponent.sub == GameViewState.SubLine.JoinedNotConnected) {
        val time = DateFormat.getTimeFormat(LocalContext.current)
        RcGameZone(
            "Waiting for $opponent to connect",
            note = GameCopy.Zone.joinedNote(opponent, game.state.staleAt?.let { time.format(Date(it)) }),
            loading = true,
            isWarning = false,
        )
    } else {
        RcGameZone(GameCopy.Zone.WAITING, note = GameCopy.Zone.WAITING_NOTE, loading = true, isWarning = false)
    }
}

@Composable
private fun Study(stage: GameStage, game: ClientGame, isCompact: Boolean) {
    val state = game.state
    val study = state.study ?: return
    val me = stage.mySide ?: Side.WHITE
    val position = state.position
    val playsAs = stage.playsAs
    RcStudyZone(
        until = stage.until(study.endsAt),
        note = when {
            playsAs != null -> LegendCopy.study(playsAs, state.turn)
            position == null -> GameCopy.Zone.STUDY_NOTE
            isCompact -> "${position.name}\n${GameCopy.Zone.STUDY_NOTE_SHORT}"
            else -> {
                val details = listOf(position.name, position.event, position.year?.toString(), position.afterLabel)
                "${details.filter { !it.isNullOrEmpty() }.joinToString(" · ")}\n${GameCopy.Zone.STUDY_NOTE_SHORT}"
            }
        },
        title = if (state.rematchOf != null && !stage.isBot) "Rematch · study as ${me.label}" else "Study the position",
        button = if (stage.isBot) "I’m Ready" else GameCopy.Zone.READY,
        isReady = study.ready[me] || game.optimistic.ready,
        waiting = "Waiting for ${stage.seats.opponent}…",
        onReady = stage.controller::ready,
    )
}

@Composable
private fun FirstMove(stage: GameStage, game: ClientGame, view: GameViewState) {
    val isMine = game.state.firstMove?.side == stage.mySide
    val stay = if (game.state.moves.isEmpty() && stage.mySide != null) " ${GameCopy.Zone.STAY}" else ""
    RcGameZone(
        if (isMine) "Make your first move" else "${stage.seats.opponent}’s first move",
        note = GameCopy.Zone.ABORT_NOTE + stay,
        until = view.countdown?.let { stage.until(it.endsAt) },
        isWarning = false,
    )
}

@Composable
private fun Reconnect(stage: GameStage, game: ClientGame) {
    if (game.restartStage(stage.controller.now) != RestartStage.None) {
        return RcGameZone(GameCopy.Zone.RESTART_TITLE, note = GameCopy.Zone.RESTART_NOTE, loading = true, isWarning = false)
    }
    val run = game.state.clocks.run
    val since = stage.disconnectedSince
    RcGameZone(
        GameCopy.Zone.RECONNECTING,
        note = GameCopy.Zone.reconnectNote(game.outbox?.san, isMyClockRunning = game.state.tc != null && run != null && run == stage.mySide),
        until = since?.let { stage.until(it + GRACE_MILLIS) },
        loading = since == null,
        action = if (stage.canReload) reload(stage) else null,
    )
}

/** "Christmas Eve Arena · 18:42 left · you’re 3rd · 14 pts" */
@Composable
private fun ArenaStrip(arena: GameArena, stage: GameStage, onOpen: () -> Unit) {
    val colors = RcTheme.colors
    var now by remember { mutableLongStateOf(stage.controller.now) }
    LaunchedEffect(arena) {
        while (true) {
            now = stage.controller.now
            delay(1_000 - now % 1_000)
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = RcSpacing.s16),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(arena.name, RcTextRole.UiStrong, color = colors.text)
            RcText(ArenaCopy.strip(arena, now), RcTextRole.Rating, color = colors.textSoft)
        }
        RcButton(
            "Standings",
            onOpen,
            variant = RcButtonVariant.Control,
            size = RcButtonSize.Small,
            description = "Standings of ${arena.name}",
        )
    }
}

/** What a game against the engine has to say: its start, a hint, a problem. */
@Composable
private fun Coach(stage: GameStage, game: ClientGame) {
    val bot = game.bot ?: return
    val device = stage.device ?: return
    val colors = RcTheme.colors
    val hint = bot.hint
    val opening = opening(stage, game)
    when {
        bot.engineError -> RcGameZone(
            GameCopy.Zone.ENGINE_TITLE,
            note = "Your game is safe.",
            action = RcAction("Try Again", icon = RcIcon.Retry, onClick = device.bot::retry),
        )
        hint != null -> Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.s16)
                .testTag("game-hint")
                .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
        ) {
            RcIconImage(RcIcon.Hint, size = RcSize.iconControl, tint = colors.accent)
            RcText(hint.text, RcTextRole.Body, Modifier.weight(1f), color = colors.text)
        }
        device.wasPaused -> RcStatusLine(LegendCopy.PAUSED)
        opening != null -> RcText(
            opening,
            RcTextRole.Ui,
            Modifier.widthIn(max = RcSize.readableMaxWidth).padding(horizontal = RcSpacing.s16),
            color = colors.textSoft,
            textAlign = TextAlign.Center,
        )
    }
}

/** Only until both sides moved. */
private fun opening(stage: GameStage, game: ClientGame): String? {
    val plies = game.state.moveList.size
    val me = stage.mySide ?: return null
    val legend = stage.legend
    return when {
        plies >= 2 || game.state.phase == GameTurnPhase.Ended -> null
        !stage.isOnServer -> GameCopy.Zone.ON_THIS_PHONE
        legend != null && plies == 0 -> LegendCopy.opening(legend, memberMovesFirst = game.state.turn == me, isHero = legend.heroSide == me)
        else -> GameCopy.Zone.CLOCKS_PENDING.takeIf { game.bot?.clocksPending == true }
    }
}

/** A finished game that was opened again. */
@Composable
private fun Ended(stage: GameStage, view: GameViewState, isCompact: Boolean) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    Column(
        Modifier.widthIn(max = RcSize.readableMaxWidth).padding(horizontal = RcSpacing.s16).testTag("game-ended"),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
    ) {
        val review = stage.overModel.primary
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
            RcText(GameCopy.Zone.ENDED_TITLE, RcTextRole.CardSerif, Modifier.semantics { heading() }, color = colors.text)
            GameCopy.endedLine(view.result, stage.seats)?.let { RcText(it, RcTextRole.Body, color = colors.textSoft) }
            stage.ratingLine?.let { RcText(it, RcTextRole.Rating, color = colors.text) }
            if (stage.canHaveReview && review == null) RcText("Too short to review.", RcTextRole.Body, color = colors.textSoft)
        }
        val buttons = @Composable {
            if (stage.canHaveReview && review != null) {
                RcButton(
                    if (review is GameOverModel.Primary.Analysing) {
                        "Open Review · analysing ${review.percent}%"
                    } else {
                        GameOverModel.button(review, stage.hasCoach)
                    },
                    { navigator.push(stage.reviewRoute) },
                    if (isCompact) Modifier else Modifier.fillMaxWidth(),
                    size = if (isCompact) RcButtonSize.Medium else RcButtonSize.Large,
                )
            }
            RcButton(
                if (stage.mySide == null) "Watch Another Game" else "New Game",
                { if (stage.mySide == null) stage.sheet = GameStage.Sheet.Watch else navigator.leaveFor(stage.newGameRoute) },
                if (isCompact) Modifier else Modifier.fillMaxWidth(),
                variant = RcButtonVariant.Secondary,
            )
        }
        if (isCompact) {
            RcButtonRow(Modifier.fillMaxWidth(), equal = false, content = buttons)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { buttons() }
        }
    }
}

/** So long the server waits for somebody who lost the connection. */
private const val GRACE_MILLIS = 30_000L
