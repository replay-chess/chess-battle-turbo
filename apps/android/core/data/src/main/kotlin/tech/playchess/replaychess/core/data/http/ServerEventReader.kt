package tech.playchess.replaychess.core.data.http

import okio.BufferedSource
import okio.ByteString.Companion.encodeUtf8
import tech.playchess.replaychess.core.data.api.ServerEvent

/** Reads an event stream (WHATWG, "server-sent events"). A last frame without an empty line after it is not delivered. */
internal class ServerEventReader(private val source: BufferedSource) {
    private var skipLineFeed = false
    private var lastId: String? = null

    /** Waits for the next event. Null at the end of the stream. */
    fun next(): ServerEvent? {
        var name = ""
        val data = StringBuilder()
        var hasData = false
        while (true) {
            val line = line() ?: return null
            when {
                line.isEmpty() -> {
                    if (hasData) return ServerEvent(name.ifEmpty { "message" }, data.toString(), lastId)
                    name = ""
                }
                line.startsWith(':') -> Unit
                else -> {
                    val value = line.substringAfter(':', "").removePrefix(" ")
                    when (line.substringBefore(':')) {
                        "event" -> name = value
                        "id" -> lastId = value
                        "data" -> {
                            if (hasData) data.append('\n')
                            data.append(value)
                            hasData = true
                        }
                    }
                }
            }
        }
    }

    /** Lines end with LF, CR or CRLF. After a CR the LF is skipped later, so that a line never waits for one more byte. */
    private fun line(): String? {
        if (skipLineFeed) {
            skipLineFeed = false
            if (!source.request(1)) return null
            if (source.buffer[0] == LF) source.skip(1)
        }
        val end = source.indexOfElement(LINE_ENDS)
        if (end < 0) return null
        val line = source.readUtf8(end)
        skipLineFeed = source.readByte() == CR
        return line.removePrefix(BYTE_ORDER_MARK)
    }

    private companion object {
        const val CR = '\r'.code.toByte()
        const val LF = '\n'.code.toByte()
        const val BYTE_ORDER_MARK = "\uFEFF"
        val LINE_ENDS = "\r\n".encodeUtf8()
    }
}
