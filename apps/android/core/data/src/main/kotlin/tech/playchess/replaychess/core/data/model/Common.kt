package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.route.BankSource
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.GamePhase
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.SessionSource

/** `{ w: …, b: … }`: one value for each side. */
@Serializable
data class Sides<T>(val w: T, val b: T) {
    operator fun get(side: Side): T = if (side == Side.WHITE) w else b
}

/** Reads and writes a row that is a list of values on the wire. */
internal abstract class RowSerializer<T, E>(
    element: KSerializer<E>,
    private val read: (List<E>) -> T,
    private val write: (T) -> List<E>,
) : KSerializer<T> {
    private val list = ListSerializer(element)
    final override val descriptor: SerialDescriptor = list.descriptor

    final override fun deserialize(decoder: Decoder): T = read(list.deserialize(decoder))

    final override fun serialize(encoder: Encoder, value: T) = list.serialize(encoder, write(value))
}

/** Two squares, `["e2","e4"]` on the wire: the last move, or an arrow. */
@Serializable(with = SquarePair.Codec::class)
data class SquarePair(val from: String, val to: String) {
    internal object Codec : RowSerializer<SquarePair, String>(String.serializer(), { SquarePair(it[0], it[1]) }, { listOf(it.from, it.to) })
}

/** The result for the person the row belongs to. */
@Serializable(with = GameResult.Codec::class)
enum class GameResult(override val key: String) : WireKey {
    Win("win"),
    Loss("loss"),
    Draw("draw"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<GameResult>("GameResult", entries, Unknown)
}

@Serializable(with = TimeClass.Codec::class)
enum class TimeClass(override val key: String) : WireKey {
    Bullet("bullet"),
    Blitz("blitz"),
    Rapid("rapid"),
    Classical("classical"),
    Daily("daily"),
    Untimed("untimed"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<TimeClass>("TimeClass", entries, Unknown)
}

/** Where a game comes from. */
@Serializable(with = GameOrigin.Codec::class)
enum class GameOrigin(override val key: String) : WireKey {
    Replay("replay"),
    ChessCom("chesscom"),
    Lichess("lichess"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<GameOrigin>("GameOrigin", entries, Unknown)
}

@Serializable(with = AnalysisStatus.Codec::class)
enum class AnalysisStatus(override val key: String) : WireKey {
    None("none"),
    Queued("queued"),
    Running("running"),
    Done("done"),
    Failed("failed"),
    Skipped("skipped"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<AnalysisStatus>("AnalysisStatus", entries, Unknown)
}

/** The server still works on it: listen to the socket, or poll. */
val AnalysisStatus.isWorking: Boolean get() = this == AnalysisStatus.Queued || this == AnalysisStatus.Running

@Serializable(with = PlayerKind.Codec::class)
enum class PlayerKind(override val key: String) : WireKey {
    Member("member"),
    Bot("bot"),
    External("external"),
    Legend("legend"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<PlayerKind>("PlayerKind", entries, Unknown)
}

/** A move grade. Its place in the list plus one is its number in `counts` and in a shared moment. */
@Serializable(with = Judgement.Codec::class)
enum class Judgement(override val key: String) : WireKey {
    Brilliant("brilliant"),
    Great("great"),
    Best("best"),
    Excellent("excellent"),
    Good("good"),
    Book("book"),
    Forced("forced"),
    Interesting("interesting"),
    Inaccuracy("inaccuracy"),
    Mistake("mistake"),
    Miss("miss"),
    Blunder("blunder"),
    Unknown(""),
    ;

    internal object Codec : WireEnumSerializer<Judgement>("Judgement", entries, Unknown)
}

@Serializable
data class OpeningName(val eco: String, val name: String)

@Serializable
data class ClockSeconds(val initialSeconds: Int, val incrementSeconds: Int = 0)

// The enums of the routes, read and written with their wire spelling.

internal object GamePhaseCodec : WireEnumSerializer<GamePhase>("GamePhase", GamePhase.entries, GamePhase.Middlegame)

internal object BankSourceCodec : WireEnumSerializer<BankSource>("BankSource", BankSource.entries, BankSource.Own)

internal object ColorChoiceCodec : WireEnumSerializer<ColorChoice>("ColorChoice", ColorChoice.entries, ColorChoice.Random)

internal object LegendEntryCodec : WireEnumSerializer<LegendEntry>("LegendEntry", LegendEntry.entries, LegendEntry.Catalogue)

internal object SessionSourceCodec : WireEnumSerializer<SessionSource>("SessionSource", SessionSource.entries, SessionSource.DeepLink)
