package tech.playchess.replaychess.feature.review.share

import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.review.GameGrades
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.KeyMoment
import tech.playchess.replaychess.core.data.model.PlayerKind
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.ReviewPlayer
import tech.playchess.replaychess.core.data.model.ShareLink
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.feature.review.game.ReviewCopy
import tech.playchess.replaychess.feature.review.shared.boardAfter
import tech.playchess.replaychess.feature.review.shared.grade
import tech.playchess.replaychess.feature.review.shared.graded
import tech.playchess.replaychess.feature.review.shared.look
import tech.playchess.replaychess.feature.review.shared.opponent
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal object ShareText {
    const val EXPLAINER = "People with the link see the board, the graded moves and the coach’s notes. They don’t need an account."
    const val IDLE = "Nothing is public yet. Create a link when you want to share this review."
    const val REVOKED = "Link turned off. Anyone opening it now sees an expired page."
    const val MESSAGE = "My game, graded move by move on Replay Chess"
    const val ANONYMOUS = "A Replay Chess player"

    fun failed(error: ApiError): String {
        if (error.isConnectionProblem) return "You’re offline. Try again when you’re back."
        if (error.code != ApiErrorCode.RATE_LIMITED) return "Couldn’t create the link. Try again."
        val wait = error.retryAfterSeconds ?: return "You’ve made a lot of links today. Try again later."
        return "You’ve made a lot of links today. Try again in ${wait(wait)}."
    }

    /** "3 h", "12 min", "40 s" */
    fun wait(seconds: Int): String = when {
        seconds >= 3600 -> "${(seconds + 3599) / 3600} h"
        seconds >= 60 -> "${(seconds + 59) / 60} min"
        else -> "${seconds.coerceAtLeast(1)} s"
    }

    /** "Link works until Jan 23" */
    fun expiry(link: ShareLink, zone: ZoneId = ZoneId.systemDefault()): String? =
        link.expiresAt.isoMillis()?.let { "Link works until ${DAY.format(Instant.ofEpochMilli(it).atZone(zone))}" }

    /** Without "https://". */
    fun shown(url: String): String = url.substringAfter("://")

    private val DAY = DateTimeFormatter.ofPattern("MMM d", Locale.ENGLISH)
}

/** What people with the link see first (`apps/web/features/share/preview.ts`). */
internal data class SharePreview(
    val title: String,
    val meta: String,
    val accuracy: Int?,
    val caption: String?,
    val board: BoardModel,
    val boardLabel: String,
) {
    companion object {
        /** The moment that cost the most. */
        fun moment(review: Review): KeyMoment? = review.review?.moments.orEmpty().maxByOrNull { it.winBefore - it.winAfter }

        private fun opponent(player: ReviewPlayer): String = when {
            player.kind != PlayerKind.Member -> player.name
            player.rating != null -> "Opponent (${player.rating})"
            else -> "Opponent"
        }

        fun of(review: Review, line: ReviewLine, showsUsername: Boolean): SharePreview {
            val you = review.players[review.you]
            val moment = moment(review)
            val content = review.review
            val best = content?.bestPly?.takeIf { content.isClean && it in line.moves.indices }
            val caption: String?
            val board: BoardModel
            val label: String
            when {
                moment != null -> {
                    val move = "${moment.moveLabel}${moment.playedSan}"
                    caption = listOf("Key moment: $move.", moment.why.firstOrNull()?.t.orEmpty()).filter(String::isNotEmpty).joinToString(" ")
                    val played = UciMove.parse(moment.playedUci)?.to
                    val grade = moment.judgement.grade
                    board = line.boardAfter(moment.ply, review.you).copy(
                        arrows = listOfNotNull(UciMove.parse(moment.bestUci)?.let { BoardArrow(it.from, it.to, BoardArrow.Paint.Custom(RcMoveGrade.Best.color)) }),
                        badges = if (played != null && grade != null) mapOf(played to BoardBadge.Grade(grade.look)) else emptyMap(),
                    )
                    label = "Key moment: $move${grade?.let { ", marked ${it.label}" }.orEmpty()}. The arrow shows ${moment.bestSan}."
                }
                best != null -> {
                    caption = content.bestDecision
                    val grade = review.analysis?.let { GameGrades(line, it.graded()).gradeAt(best)?.look } ?: RcMoveGrade.Best
                    board = line.boardAfter(best, review.you).copy(badges = mapOf(line.moves[best].to to BoardBadge.Grade(grade)))
                    label = "Best decision. ${content.bestDecision.orEmpty()}".trim()
                }
                else -> {
                    caption = null
                    board = line.boardAfter(line.size - 1, review.you)
                    label = "Final position"
                }
            }
            return SharePreview(
                title = "${if (showsUsername) you.name else ShareText.ANONYMOUS} vs ${opponent(review.opponent)}",
                meta = listOf(review.game.tc.label, ReviewCopy.unbroken(review.game.endLabel)).filter(String::isNotEmpty).joinToString(" · "),
                accuracy = review.analysis?.accuracy?.get(review.you),
                caption = caption,
                board = board,
                boardLabel = label,
            )
        }
    }
}
