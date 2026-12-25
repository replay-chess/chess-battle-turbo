package tech.playchess.replaychess.core.realtime.transport

import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class OkHttpSocketTransportTest {
    private val web = MockWebServer()
    private val heard = LinkedBlockingQueue<String>()
    private val listener = object : SocketTransport.Listener {
        override fun onFrame(frame: String) {
            heard += frame
        }

        override fun onClosed() {
            heard += CLOSED
        }
    }

    @Before
    fun start() = web.start()

    @After
    fun stop() = web.close()

    private fun next(): String? = heard.poll(5, TimeUnit.SECONDS)

    private fun open() = OkHttpSocketTransport("ws://${web.hostName}:${web.port}").open(listener)

    private fun serve(onOpen: (WebSocket) -> Unit = {}, onMessage: (WebSocket, String) -> Unit = { _, _ -> }) = web.enqueue(
        MockResponse.Builder().webSocketUpgrade(
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = onOpen(webSocket)

                override fun onMessage(webSocket: WebSocket, text: String) = onMessage(webSocket, text)

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, null)
                }
            },
        ).build(),
    )

    @Test
    fun `asks for the socket as the server expects it`() {
        serve()
        open()
        val request = web.takeRequest()
        assertEquals("/socket.io/?EIO=4&transport=websocket", request.target)
        // The server refuses an origin that it does not know, and lets those pass that send none.
        assertNull(request.headers["Origin"])
        assertNull(request.headers["Cookie"])
        assertNull(request.headers["Authorization"])
    }

    @Test
    fun `carries text both ways and keeps the order`() {
        serve(onMessage = { socket, text -> repeat(50) { socket.send("$text$it") } })
        val link = open()
        link.send("a")
        assertEquals(List(50) { "a$it" }, List(50) { next() })
        link.close()
    }

    @Test
    fun `tells once that the server closed`() {
        serve(onOpen = { it.close(1001, "restart") })
        open()
        assertEquals(CLOSED, next())
        assertNull(heard.poll(300, TimeUnit.MILLISECONDS))
    }

    @Test
    fun `tells once that there is no socket`() {
        web.enqueue(MockResponse(code = 403))
        open()
        assertEquals(CLOSED, next())
        assertNull(heard.poll(300, TimeUnit.MILLISECONDS))
    }

    private companion object {
        const val CLOSED = "closed"
    }
}
