@file:OptIn(ExperimentalSerializationApi::class, SealedSerializationApi::class)

package tech.playchess.replaychess.core.data.model

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SealedSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.modules.SerializersModule
import java.time.Instant

/** A value with the spelling the web uses in addresses and the API uses on the wire. */
interface WireKey {
    val key: String
}

/** The entry spelled [raw], or null. */
inline fun <reified E> wireKeyOf(raw: String?): E? where E : Enum<E>, E : WireKey =
    raw?.let { value -> enumValues<E>().firstOrNull { it.key == value } }

/**
 * Reads an enum of the API. A value this version of the app does not know becomes [fallback] instead of an error
 * (ruling R3), also inside lists and maps:
 *
 * ```
 * @Serializable(with = Colour.Codec::class)
 * enum class Colour(override val key: String) : WireKey {
 *     White("white"), Black("black"), Unknown("");
 *     internal object Codec : WireEnumSerializer<Colour>("Colour", entries, Unknown)
 * }
 * ```
 */
abstract class WireEnumSerializer<E>(
    name: String,
    private val entries: List<E>,
    private val fallback: E,
) : KSerializer<E> where E : Enum<E>, E : WireKey {
    final override val descriptor: SerialDescriptor = WireEnumDescriptor(
        PrimitiveSerialDescriptor("tech.playchess.replaychess.$name", PrimitiveKind.STRING),
        entries.map(WireKey::key).filterTo(mutableSetOf(), String::isNotEmpty),
    )

    final override fun deserialize(decoder: Decoder): E {
        val raw = decoder.decodeString()
        // The coach writes the judgements in capitals, everything else in small letters.
        return entries.firstOrNull { it.key.equals(raw, ignoreCase = true) } ?: fallback
    }

    final override fun serialize(encoder: Encoder, value: E) = encoder.encodeString(value.key)
}

/** Lets the contract test compare the values we know with the values the server sends. */
internal class WireEnumDescriptor(text: SerialDescriptor, val keys: Set<String>) : SerialDescriptor by text

/**
 * A list in which one element that cannot be read is left out instead of losing the whole page (`01` section 10.4): search
 * results, games, tournaments, Mistake Bank rows.
 */
typealias LenientList<T> = @Serializable(with = LenientListSerializer::class) List<T>

class LenientListSerializer<T>(private val element: KSerializer<T>) : KSerializer<List<T>> {
    private val list = ListSerializer(element)
    override val descriptor: SerialDescriptor = list.descriptor

    override fun deserialize(decoder: Decoder): List<T> {
        if (decoder !is JsonDecoder) return list.deserialize(decoder)
        val items = decoder.decodeJsonElement() as? JsonArray ?: return emptyList()
        return items.mapNotNull { item -> runCatching { decoder.json.decodeFromJsonElement(element, item) }.getOrNull() }
    }

    override fun serialize(encoder: Encoder, value: List<T>) = list.serialize(encoder, value)
}

/** The one JSON setting for API bodies, socket payloads and files the app writes. */
val RcJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = true
    serializersModule = SerializersModule {
        // A kind of block or row that a newer server sends reads as Unknown.
        polymorphicDefaultDeserializer(LegalBlock::class) { LegalBlock.Unknown.serializer() }
        polymorphicDefaultDeserializer(BankStart::class) { BankStart.Unknown.serializer() }
    }
}

/**
 * For the few request bodies in which the server wants `null` written out (`AttemptIn`, `SkipBody`). Fields that may be
 * missing carry `@EncodeDefault(NEVER)` there.
 */
internal val RcJsonWithNulls: Json = Json(RcJson) { explicitNulls = true }

/** Epoch milliseconds of an ISO 8601 time from the API, or null when it is missing or not a time. */
fun String?.isoMillis(): Long? = this?.let { text -> runCatching { Instant.parse(text).toEpochMilli() }.getOrNull() }

/** The time as the API writes and reads it: `2026-12-24T18:30:00.000Z`. */
fun isoTime(epochMillis: Long): String {
    val text = Instant.ofEpochMilli(epochMillis).toString()
    return if ('.' in text) text else text.dropLast(1) + ".000Z"
}
