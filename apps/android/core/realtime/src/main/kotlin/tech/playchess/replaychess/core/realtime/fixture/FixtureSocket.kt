package tech.playchess.replaychess.core.realtime.fixture

import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.transport.SocketTransport

/**
 * Stands in for the socket server while `LaunchOptions.fixtures` names a scenario. Only the debug build has an implementation.
 */
internal interface FixtureSocket {
    /** Plays the socket scripts of the scenario. */
    val transport: SocketTransport

    /** The time in the scenario. */
    val clock: ServerClock
}
