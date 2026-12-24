package tech.playchess.replaychess.core.data.route

import java.io.ByteArrayOutputStream

/** A path and its query, read and written the way a browser does. No Android classes, so it is tested on the JVM. */
class WebAddress private constructor(
    val segments: List<String>,
    private val query: List<Pair<String, String>>,
    val fragment: String?,
) {
    /** The first value of [name], or null when it is missing or blank. */
    operator fun get(name: String): String? = query.firstOrNull { it.first == name }?.second?.takeIf(String::isNotBlank)

    fun int(name: String): Int? = this[name]?.trim()?.toIntOrNull()

    fun flag(name: String): Boolean? = when (this[name]) {
        "1" -> true
        "0" -> false
        else -> null
    }

    fun list(name: String): List<String> =
        this[name]?.split(',')?.map(String::trim)?.filter(String::isNotEmpty)?.distinct().orEmpty()

    /** The address without its host: always starts with "/". */
    val path: String get() = segments.joinToString("/", prefix = "/") { encode(it) }

    override fun toString(): String = build(segments, query, fragment)

    companion object {
        /** Reads what follows the host: `/a/b?x=1#c`. A missing first slash is allowed. */
        fun parse(raw: String): WebAddress {
            val fragment = raw.substringAfter('#', "").takeIf(String::isNotEmpty)
            val beforeFragment = raw.substringBefore('#')
            val path = beforeFragment.substringBefore('?')
            val query = beforeFragment.substringAfter('?', "")
            return WebAddress(
                segments = path.split('/').filter(String::isNotEmpty).map { decode(it, plusIsSpace = false) },
                query = query.split('&').filter(String::isNotEmpty).map { part ->
                    decode(part.substringBefore('='), true) to decode(part.substringAfter('=', ""), true)
                },
                fragment = fragment?.let { decode(it, plusIsSpace = false) },
            )
        }

        /** Writes `/a/b?x=1`. Null values are left out. */
        fun of(vararg segments: String, query: List<Pair<String, Any?>> = emptyList(), fragment: String? = null): String =
            build(segments.toList(), query.mapNotNull { (k, v) -> v?.let { k to it.toString() } }, fragment)

        private fun build(segments: List<String>, query: List<Pair<String, String>>, fragment: String?): String = buildString {
            append(segments.joinToString("/", prefix = "/") { encode(it) })
            query.forEachIndexed { i, (k, v) ->
                append(if (i == 0) '?' else '&').append(encode(k)).append('=').append(encode(v))
            }
            if (fragment != null) append('#').append(encode(fragment))
        }

        private const val UNRESERVED = "-_.~@:,"

        private fun encode(value: String): String = buildString {
            for (byte in value.encodeToByteArray()) {
                val c = byte.toInt().toChar()
                if (byte >= 0 && (c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c in UNRESERVED)) {
                    append(c)
                } else {
                    append('%').append("%02X".format(byte.toInt() and 0xFF))
                }
            }
        }

        private fun hex(high: Char, low: Char): Int? {
            val h = high.digitToIntOrNull(16) ?: return null
            val l = low.digitToIntOrNull(16) ?: return null
            return h * 16 + l
        }

        /** A broken escape such as "%zz" stays as it is. */
        private fun decode(value: String, plusIsSpace: Boolean): String {
            if ('%' !in value && '+' !in value) return value
            val out = ByteArrayOutputStream(value.length)
            var i = 0
            while (i < value.length) {
                val c = value[i]
                val byte = if (c == '%' && i + 2 < value.length) hex(value[i + 1], value[i + 2]) else null
                when {
                    byte != null -> {
                        out.write(byte)
                        i += 3
                    }
                    c == '+' && plusIsSpace -> {
                        out.write(' '.code)
                        i++
                    }
                    else -> {
                        val end = if (c.isHighSurrogate() && i + 1 < value.length) i + 2 else i + 1
                        out.write(value.substring(i, end).encodeToByteArray())
                        i = end
                    }
                }
            }
            return out.toByteArray().decodeToString()
        }
    }
}
