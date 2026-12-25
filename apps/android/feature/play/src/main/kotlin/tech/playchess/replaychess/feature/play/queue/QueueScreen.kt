package tech.playchess.replaychess.feature.play.queue

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.game.BoardEdge
import tech.playchess.replaychess.core.board.game.RcClockFace
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBar
import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButtonRow
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCountdown
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.core.realtime.queue.QueueErrorKind
import tech.playchess.replaychess.core.realtime.queue.QueueState
import tech.playchess.replaychess.feature.play.support.Announcement
import tech.playchess.replaychess.feature.play.support.ButtonNote
import tech.playchess.replaychess.feature.play.support.Fact
import tech.playchess.replaychess.feature.play.support.FactRows
import tech.playchess.replaychess.feature.play.support.FollowWays
import tech.playchess.replaychess.feature.play.support.OwnBarScreen
import tech.playchess.replaychess.feature.play.support.PlayStage
import tech.playchess.replaychess.feature.play.support.StageHeading
import tech.playchess.replaychess.feature.play.support.WideButton
import tech.playchess.replaychess.feature.play.support.ownPlayer
import tech.playchess.replaychess.feature.play.support.ratingText
import tech.playchess.replaychess.feature.play.support.rememberPicture
import tech.playchess.replaychess.feature.play.support.rememberServerNow

@Composable
internal fun QueueScreen(route: AppRoute.Queue) {
    val model = hiltViewModel<QueueScreenModel, QueueScreenModel.Factory> { it.create(route) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    BackHandler(onBack = model::back)
    QueueContent(state, model)
}

@Composable
internal fun QueueContent(state: QueueScreenState, model: QueueScreenModel) {
    val queue = state.queue
    val clock = RcClockFace.Idle(state.clock.initialSeconds * 1_000L)
    val now = rememberServerNow()
    OwnBarScreen(
        title = QueueCopy.clockLine(state.clock, state.isRated),
        back = "Play",
        onBack = model::back,
        modifier = Modifier
            .testTag("queue-${queue.state.name.lowercase()}")
            .then(if (queue.state.isSearch || queue.state == QueueState.Matched) Modifier.keepScreenOn() else Modifier),
    ) {
        PlayStage(
            state.board,
            QueueCopy.boardLabel(queue.join?.ticket?.preview, waiting = queue.match == null),
            top = { compact -> OpponentBar(state, clock, compact) },
            bottom = { compact ->
                RcPlayerBar(
                    ownPlayer(state.me, state.rating),
                    BoardEdge.Top,
                    note = RcPlayerNote(queue.match?.let { "You play ${it.event.you.label}" } ?: QueueCopy.colorWish(state.search.color)),
                    clock = clock,
                    clockLabel = "Your clock",
                    compact = compact,
                )
            },
            footer = { Buttons(state, model, now) },
        ) {
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.s12)) {
                Announcement(QueueCopy.announcement(queue, state.search))
                Heading(state, now)
                when (queue.state) {
                    QueueState.Initializing, QueueState.Searching, QueueState.Widened -> Searching(state, now)
                    QueueState.Matched -> Matched(state)
                    QueueState.Cancelling, QueueState.Creating -> Busy("One moment…")
                    QueueState.Timeout, QueueState.Error, QueueState.Offline -> Unit
                }
            }
        }
    }
}

@Composable
private fun OpponentBar(state: QueueScreenState, clock: RcClockFace, compact: Boolean) {
    val queue = state.queue
    val found = queue.match?.event?.opponent
    val note = when (queue.state) {
        QueueState.Initializing, QueueState.Searching, QueueState.Widened -> RcPlayerNote(QueueCopy.OPPONENT_SEARCHING, pulses = true)
        QueueState.Timeout, QueueState.Creating -> RcPlayerNote(QueueCopy.OPPONENT_NOBODY)
        QueueState.Matched -> RcPlayerNote(queue.match?.event?.you?.opposite?.label.orEmpty())
        QueueState.Cancelling, QueueState.Error, QueueState.Offline -> RcPlayerNote("Not searching")
    }
    val reduce = RcTheme.reduceMotion
    // The found player slides in from the side.
    AnimatedContent(
        found,
        transitionSpec = {
            val enter = if (reduce) EnterTransition.None else fadeIn(RcMotion.pop.spec(false)) + slideInHorizontally(RcMotion.pop.spec(false)) { -it / 12 }
            enter togetherWith if (reduce) ExitTransition.None else fadeOut(RcMotion.pop.spec(false))
        },
        contentKey = { it?.ref },
        label = "opponent",
    ) { opponent ->
        val player = if (opponent == null) {
            RcPlayer(QueueCopy.OPPONENT, style = RcAvatarStyle.Ink, initials = "?")
        } else {
            RcPlayer(
                opponent.displayName,
                rating = ratingText(opponent.rating, opponent.provisional),
                picture = rememberPicture(opponent.avatarUrl),
                seed = opponent.ref,
            )
        }
        RcPlayerBar(player, BoardEdge.Bottom, note = note, clock = clock, compact = compact)
    }
}

// The words

/** How long a button has to wait, after too many aborted or too many bot games. */
private fun QueueScreenState.waits(now: Long): Long = queue.error?.retryAt?.let { maxOf(0, it - now) } ?: 0

@Composable
private fun Heading(state: QueueScreenState, now: Long) {
    val queue = state.queue
    val colors = RcTheme.colors
    val clock = QueueCopy.clockText(queue.join?.elapsed(now) ?: 0)
    val pool = queue.pool(state.search)
    when (queue.state) {
        QueueState.Initializing -> StageHeading(QueueCopy.CONNECTING, QueueCopy.joining(pool))
        QueueState.Searching, QueueState.Widened -> StageHeading(
            "${QueueCopy.SEARCHING} · $clock",
            QueueCopy.FINDING,
            message = QueueCopy.STUDY_NOTE.takeIf { queue.state == QueueState.Searching && (queue.join?.ticket?.studySeconds ?: 0) > 0 },
        )
        QueueState.Cancelling -> StageHeading(QueueCopy.CANCELLING_EYEBROW, QueueCopy.CANCELLING_TITLE)
        QueueState.Creating -> StageHeading(QueueCopy.CREATING_EYEBROW, QueueCopy.CREATING_TITLE)
        QueueState.Offline ->
            StageHeading(QueueCopy.OFFLINE_EYEBROW, QueueCopy.OFFLINE_TITLE, message = QueueCopy.OFFLINE_BODY, color = colors.warn, icon = RcIcon.Offline)
        QueueState.Timeout -> StageHeading(
            QueueCopy.timeoutEyebrow(queue.searchedMillis ?: 0),
            QueueCopy.TIMEOUT_TITLE,
            message = QueueCopy.timeoutBody(pool, state.search.clock, queue.widened?.merged == true),
        )
        QueueState.Matched -> StageHeading(
            QueueCopy.MATCH_EYEBROW,
            queue.match?.event?.opponent?.let { "vs ${it.displayName} ${ratingText(it.rating, it.provisional)}" }.orEmpty(),
            message = queue.match?.event?.let { "You play ${it.you.label} · ${QueueCopy.clockLine(state.clock, it.rated)}" },
            color = colors.good,
            icon = RcIcon.Selected,
        )
        QueueState.Error -> {
            val left = QueueCopy.clockText(Math.ceilDiv(state.waits(now), 1_000) * 1_000)
            StageHeading(
                QueueCopy.ERROR_EYEBROW,
                QueueCopy.errorTitle(queue.error),
                message = when (queue.error?.kind) {
                    QueueErrorKind.InGame -> QueueCopy.IN_GAME_BODY
                    QueueErrorKind.Moved -> QueueCopy.MOVED_BODY
                    QueueErrorKind.BotFailed ->
                        if (state.waits(now) > 0) "Too many new games. Try again in $left." else QueueCopy.BOT_FAILED_BODY
                    QueueErrorKind.RateLimited ->
                        if (state.waits(now) > 0) QueueCopy.rateLimited(left) else "You can queue again now."
                    else -> QueueCopy.ERROR_BODY
                },
                color = colors.bad,
                icon = RcIcon.StatusWarn,
            )
        }
    }
}

@Composable
private fun Searching(state: QueueScreenState, now: Long) {
    val queue = state.queue
    val ticket = queue.join?.ticket
    val position = if (ticket == null && state.search.start == OnlineStart.Legend) "Legend position" else QueueCopy.position(ticket?.preview)
    FactRows(
        listOf(
            Fact("Time", QueueCopy.timeRow(queue, state.search)),
            Fact("Position", position),
            Fact("Rating", (queue.widened?.range ?: ticket?.range)?.let(QueueCopy::range) ?: "Near yours"),
        ),
    )
    if (queue.restarting) RcBanner(QueueCopy.RESTARTING, tone = RcBannerTone.Warn)
    val widened = queue.widened
    if (queue.held != null) {
        RcBanner(QueueCopy.held(queue.heldSeconds(now)))
    } else if (widened != null) {
        RcBanner(QueueCopy.widened(widened.range.plusMinus, widened.merged, queue.pool(state.search)))
    }
}

@Composable
private fun Matched(state: QueueScreenState) {
    val match = state.queue.match ?: return
    val colors = RcTheme.colors
    if (match.event.pairCap) RcBanner(QueueCopy.PAIR_CAP_NOTE)
    if (match.event.merged && match.event.preset != state.search.clock.key) RcBanner(QueueCopy.MERGED_NOTE)
    val ends = state.matchEndsAt
    val study = state.queue.join?.ticket?.studySeconds ?: 0
    if (ends != null) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = RcSize.touchTarget),
            Arrangement.spacedBy(RcSpacing.s12),
            Alignment.CenterVertically,
        ) {
            if (ends > SystemClock.elapsedRealtime()) {
                val label = if (study > 0) QueueCopy.STUDY_STARTS_IN else QueueCopy.GAME_STARTS_IN
                RcOverline(label, Modifier.weight(1f, fill = false), heading = false)
                RcCountdown(ends, match.total, isUrgent = false)
            } else {
                RcSpinner(size = RcSize.iconControl)
                Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
                    RcText(QueueCopy.STARTING, RcTextRole.Button, color = colors.text)
                    RcText(if (study > 0) QueueCopy.readyStudy(study) else QueueCopy.READY_START, RcTextRole.Ui, color = colors.textSoft)
                }
            }
        }
    }
    state.queue.join?.ticket?.preview?.let { preview ->
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(preview.name, RcTextRole.Button, color = colors.text)
            RcText(QueueCopy.positionDetail(preview), RcTextRole.Ui, color = colors.textSoft)
        }
    }
}

@Composable
internal fun Busy(text: String) = Row(
    Modifier.semantics(mergeDescendants = true) {},
    Arrangement.spacedBy(RcSpacing.s8),
    Alignment.CenterVertically,
) {
    RcSpinner(color = RcTheme.colors.textSoft)
    RcText(text, RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
}

// The buttons

@Composable
private fun ColumnScope.Buttons(state: QueueScreenState, model: QueueScreenModel, now: Long) {
    when (state.queue.state) {
        QueueState.Initializing, QueueState.Searching, QueueState.Widened ->
            WideButton(QueueCopy.CANCEL, model::cancel, variant = RcButtonVariant.Secondary)
        QueueState.Cancelling ->
            WideButton(QueueCopy.CANCEL, {}, variant = RcButtonVariant.Secondary, loading = true, loadingLabel = QueueCopy.CANCELLING_EYEBROW)
        QueueState.Creating -> WideButton(QueueCopy.PLAY_BOT, {}, loading = true, loadingLabel = QueueCopy.CREATING_EYEBROW)
        QueueState.Matched -> {
            WideButton(QueueCopy.GO_TO_BOARD, model::goToBoard, trailingIcon = RcIcon.Forward)
            ButtonNote(QueueCopy.OPENS_ITSELF)
        }
        QueueState.Offline -> WideButton(QueueCopy.BACK_TO_PLAY, model::cancel, variant = RcButtonVariant.Secondary)
        QueueState.Timeout -> {
            WideButton(QueueCopy.PLAY_BOT, model::playBot)
            RcButtonRow(Modifier.fillMaxWidth()) {
                WideButton(QueueCopy.TRY_AGAIN, model::retry, variant = RcButtonVariant.Secondary)
                WideButton(QueueCopy.BACK_TO_PLAY, model::cancel, variant = RcButtonVariant.Secondary)
            }
        }
        QueueState.Error -> {
            val error = state.queue.error
            val mayTry = state.waits(now) == 0L
            when (error?.kind) {
                QueueErrorKind.InGame ->
                    if (error.gameRef != null) {
                        WideButton(QueueCopy.RETURN_TO_GAME, model::returnToGame)
                    } else {
                        WideButton(QueueCopy.TRY_AGAIN, model::retry)
                    }
                QueueErrorKind.Moved -> WideButton(QueueCopy.SEARCH_HERE, model::retry)
                QueueErrorKind.BotFailed -> WideButton(QueueCopy.TRY_AGAIN, model::playBot, enabled = mayTry)
                else -> WideButton(QueueCopy.TRY_AGAIN, model::retry, enabled = mayTry)
            }
            WideButton(QueueCopy.BACK_TO_PLAY, model::cancel, variant = RcButtonVariant.Secondary)
        }
    }
}
