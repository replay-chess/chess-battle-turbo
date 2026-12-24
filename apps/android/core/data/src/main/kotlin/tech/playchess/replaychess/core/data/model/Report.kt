@file:OptIn(ExperimentalSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

/** Why something is reported. Each kind of [Report] names the ones it takes. */
@Serializable(with = ReportReason.Codec::class)
enum class ReportReason(override val key: String) : WireKey {
    Cheating("cheating"),
    Abuse("abuse"),
    InappropriateName("inappropriate_name"),
    Offensive("offensive"),
    Wrong("wrong"),
    WrongSolution("wrong_solution"),
    BetterMove("better_move"),
    IllegalMove("illegal_move"),
    TextWrong("text_wrong"),
    Other("other"),
    ;

    internal object Codec : WireEnumSerializer<ReportReason>("ReportReason", entries, Other)
}

/** Body of `POST /api/reports`: [note] is what the member wrote. */
@Serializable
@JsonClassDiscriminator("targetType")
sealed interface Report {
    /** Cheating, abuse, inappropriate name, other. */
    @Serializable
    @SerialName("user")
    data class Player(val targetRef: String, val reason: ReportReason, val note: String? = null) : Report

    /** Cheating, abuse, other. */
    @Serializable
    @SerialName("game")
    data class Game(
        val targetRef: String,
        val reportedUserRef: String,
        val reason: ReportReason,
        val note: String? = null,
    ) : Report

    /** Offensive, wrong, other. */
    @Serializable
    @SerialName("coach_answer")
    data class CoachAnswer(val targetRef: String, val reason: ReportReason, val note: String? = null) : Report

    /** Abuse, inappropriate name, other. [targetRef] is the code of the link. */
    @Serializable
    @SerialName("shared_position")
    data class SharedPosition(val targetRef: String, val reason: ReportReason, val note: String? = null) : Report

    /** A Mistake Bank position. Wrong solution, better move, illegal move, text wrong, other. */
    @Serializable
    @SerialName("mistake")
    data class BankPosition(
        val targetRef: String,
        val reason: ReportReason,
        val note: String? = null,
        val fen: String,
    ) : Report

    /** The reasons of [BankPosition]. */
    @Serializable
    @SerialName("puzzle")
    data class Puzzle(
        val targetRef: String,
        val reason: ReportReason,
        val note: String? = null,
        val fen: String,
    ) : Report
}

/** [duplicate]: this member reported it before. */
@Serializable
data class ReportReceipt(val ref: String, val duplicate: Boolean = false)
