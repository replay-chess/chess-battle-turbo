package tech.playchess.replaychess.core.data.http

import okio.Buffer
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ServerEvent

class ServerEventReaderTest {
    /** Gives [size] bytes per read, as a slow line does. */
    private fun read(text: String, size: Int = Int.MAX_VALUE): List<ServerEvent> {
        val bytes = Buffer().writeUtf8(text)
        val source = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long = bytes.read(sink, minOf(byteCount, size.toLong()))

            override fun timeout() = Timeout.NONE

            override fun close() = Unit
        }
        val reader = ServerEventReader(source.buffer())
        return generateSequence { reader.next() }.toList()
    }

    @Test
    fun `lines end in three ways, also in the middle of a read`() {
        val expected = listOf(ServerEvent("a", "1\n2", "x"), ServerEvent("message", "ü", "x"))
        for (end in listOf("\n", "\r\n", "\r")) {
            val text = listOf(": comment", "id: x", "event: a", "data: 1", "data:2", "", "data: ü", "", "").joinToString(end)
            for (size in listOf(1, 2, 5, 1_000)) assertEquals("$size bytes, ${end.map { it.code }}", expected, read(text, size))
        }
    }

    @Test
    fun `only whole frames with data count`() {
        assertEquals(emptyList<ServerEvent>(), read("event: a\n\ndata: half"))
        assertEquals(emptyList<ServerEvent>(), read("data: half\n"))
        assertEquals(listOf(ServerEvent("message", "")), read("event: a\n\ndata\n\n"))
        assertEquals(listOf(ServerEvent("message", " two spaces")), read("\uFEFFretry: 5\ndata:  two spaces\n\n"))
    }
}
