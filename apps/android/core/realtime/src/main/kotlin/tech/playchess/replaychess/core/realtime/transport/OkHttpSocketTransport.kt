package tech.playchess.replaychess.core.realtime.transport

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * A WebSocket to the real server. There is no `Origin` header, because the server refuses origins it does not know, and no
 * cookie jar (`03` section 3.1). The server measures the connection with its own pings, so OkHttp sends none.
 */
internal class OkHttpSocketTransport(socketOrigin: String) : SocketTransport {
    private val request = Request.Builder().url("$socketOrigin/socket.io/?EIO=4&transport=websocket").build()
    private val client by lazy {
        OkHttpClient.Builder()
            .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .build()
    }

    override fun open(listener: SocketTransport.Listener): SocketTransport.Link {
        val socket = client.newWebSocket(request, Forward(listener))
        return object : SocketTransport.Link {
            override fun send(frame: String) {
                socket.send(frame)
            }

            override fun close() {
                // False: the close frame cannot be sent any more.
                if (!socket.close(NORMAL_CLOSURE, null)) socket.cancel()
            }
        }
    }

    private class Forward(private val listener: SocketTransport.Listener) : WebSocketListener() {
        private val closed = AtomicBoolean()

        override fun onMessage(webSocket: WebSocket, text: String) = listener.onFrame(text)

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(NORMAL_CLOSURE, null)
            closed()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = closed()

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = closed()

        private fun closed() {
            if (closed.compareAndSet(false, true)) listener.onClosed()
        }
    }

    private companion object {
        const val CONNECT_TIMEOUT_SECONDS = 10L
        const val NORMAL_CLOSURE = 1000
    }
}
