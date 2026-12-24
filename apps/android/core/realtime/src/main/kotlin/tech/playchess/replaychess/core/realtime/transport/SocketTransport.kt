package tech.playchess.replaychess.core.realtime.transport

/** Carries text frames to and from the socket server. */
internal interface SocketTransport {
    /** Starts to connect. [listener] may be called on any thread, but never by two threads at once. */
    fun open(listener: Listener): Link

    interface Link {
        fun send(frame: String)

        /** Ends the connection. The listener hears nothing more that matters. */
        fun close()
    }

    interface Listener {
        fun onFrame(frame: String)

        /** Once, however the connection ended: refused, lost or closed by the server. */
        fun onClosed()
    }
}
