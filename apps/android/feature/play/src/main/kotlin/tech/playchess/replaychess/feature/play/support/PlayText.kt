package tech.playchess.replaychess.feature.play.support

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.HubRating
import tech.playchess.replaychess.core.data.model.HubRatings
import tech.playchess.replaychess.core.data.model.MembershipState
import tech.playchess.replaychess.core.data.model.PaymentIssueState
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.realtime.queue.QueueCopy
import tech.playchess.replaychess.core.realtime.queue.ratingPool

/** The usual start of a game. */
internal const val START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

/** "Blitz" */
internal val ClockPreset.pool: String get() = QueueCopy.poolLabel(ratingPool)

/** "Blitz 5+3" */
internal val ClockPreset.poolLabel: String get() = "$pool $key"

internal val ClockPreset.seconds: ClockSeconds get() = ClockSeconds(initialSeconds, incrementSeconds)

/** Which side stands first in a FEN. */
internal fun sideToMove(fen: String): Side = if (fen.substringAfter(' ', "w").startsWith('b')) Side.BLACK else Side.WHITE

/** "White to move" */
internal val Side.toMove: String get() = "$label to move"

internal val ColorChoice.side: Side?
    get() = when (this) {
        ColorChoice.White -> Side.WHITE
        ColorChoice.Black -> Side.BLACK
        ColorChoice.Random -> null
    }

internal val Side.choice: ColorChoice get() = if (this == Side.WHITE) ColorChoice.White else ColorChoice.Black

internal val ColorChoice.title: String get() = name

/** "Random colour", "You play White" */
internal val ColorChoice.sentence: String get() = side?.let { "You play ${it.label}" } ?: "Random colour"

/** The side at the bottom of a preview: White for a random colour. */
internal val ColorChoice.previewSide: Side get() = side ?: Side.WHITE

/** "1184", and "1184?" before the fifth rated game (`packages/game-core/src/rating/display.ts`). */
internal fun ratingText(rating: Int, games: Int): String = ratingText(rating, isProvisional = games < PROVISIONAL_GAMES)

internal fun ratingText(rating: Int, isProvisional: Boolean): String = if (isProvisional) "$rating?" else "$rating"

private const val PROVISIONAL_GAMES = 5

internal operator fun HubRatings.get(pool: TimeClass): HubRating = when (pool) {
    TimeClass.Bullet -> bullet
    TimeClass.Rapid, TimeClass.Classical -> rapid
    else -> blitz
}

/** Null while the number is only the start value. */
internal val HubRating.shown: String? get() = if (known) ratingText(rating, games) else null

/** "0:07", rounded down. */
internal fun elapsedText(millis: Long): String = QueueCopy.clockText(millis)

/** "0:30", rounded up. */
internal fun secondsText(seconds: Int): String = "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"

internal fun secondsUntil(until: Long, now: Long): Int = maxOf(0, Math.ceilDiv(until - now, 1_000)).toInt()

/** Why the API refused a member's request, or null when it was something else. */
internal val ApiError.paywallReason: PaywallReason?
    get() = when (code) {
        ApiErrorCode.SUBSCRIPTION_REQUIRED -> PaywallReason.of(reason)
        ApiErrorCode.PAYMENT_UPDATE_REQUIRED -> PaywallReason.PaymentFailed
        else -> null
    }

/** Why a member's part is closed for this account. */
internal val Entitlement.paywallReason: PaywallReason
    get() = when {
        state == MembershipState.Paused -> PaywallReason.Paused
        state == MembershipState.None -> if (trial.eligible) PaywallReason.TrialAvailable else PaywallReason.TrialUsed
        paymentIssue?.state == PaymentIssueState.Expired -> PaywallReason.PaymentFailed
        state == MembershipState.Lapsed && trial.used && planKey == null -> PaywallReason.TrialUsed
        else -> PaywallReason.Expired
    }

/** What the app says to somebody without a membership. No price and no trial: the paywall asks the store for both (R11, R29). */
internal object MemberText {
    fun message(reason: PaywallReason, to: String): String = when (reason) {
        PaywallReason.Required, PaywallReason.TrialAvailable -> "A membership lets you $to."
        PaywallReason.TrialUsed, PaywallReason.Expired -> "Your membership has ended. Renew it to $to."
        PaywallReason.PaymentFailed -> "Your last payment didn’t go through. Update your payment method to $to."
        PaywallReason.Paused -> "Your membership is paused. Resume it to $to."
    }

    fun title(reason: PaywallReason): String = when (reason) {
        PaywallReason.Required, PaywallReason.TrialAvailable -> "Part of the Membership"
        PaywallReason.TrialUsed, PaywallReason.Expired -> "Membership Ended"
        PaywallReason.PaymentFailed -> "Payment Problem"
        PaywallReason.Paused -> "Membership Paused"
    }

    fun button(reason: PaywallReason): String = when (reason) {
        PaywallReason.Required, PaywallReason.TrialAvailable -> "See Membership"
        PaywallReason.TrialUsed, PaywallReason.Expired -> "Renew Membership"
        PaywallReason.PaymentFailed -> "Update Payment"
        PaywallReason.Paused -> "Resume Membership"
    }
}
