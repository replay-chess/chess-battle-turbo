package tech.playchess.replaychess.core.realtime.transport

import org.junit.Assert.assertEquals
import org.junit.Test
import tech.playchess.replaychess.core.realtime.wire.json

/** The frames of `03` section 3.3, as they are on the wire. */
class SocketPacketTest {
    private val empty = json()

    private fun check(frame: String, packet: SocketPacket) = assertEquals(frame, packet, SocketPacket.decode(frame))

    @Test
    fun `reads what the server sends`() {
        check(
            """0{"sid":"x","upgrades":[],"pingInterval":10000,"pingTimeout":8000,"maxPayload":100000}""",
            SocketPacket.Open(pingInterval = 10_000, pingTimeout = 8_000),
        )
        check("1", SocketPacket.Close)
        check("2", SocketPacket.Ping)
        check("""40{"sid":"abc"}""", SocketPacket.Connected)
        check("40", SocketPacket.Connected)
        check("41", SocketPacket.Disconnected)
        check("""44{"message":"unauthorized","data":{"code":"unauthorized"}}""", SocketPacket.Refused("unauthorized"))
        check("""44{"message":"xhr poll error"}""", SocketPacket.Refused("xhr poll error"))
        check("""42["session:hello",{"bootId":"b","useq":3}]""", SocketPacket.Event("session:hello", json("bootId" to "b", "useq" to 3)))
        check("""42["system:notice",null]""", SocketPacket.Event("system:notice", empty))
        check("""42["system:notice"]""", SocketPacket.Event("system:notice", empty))
        check("""4217["with an id",{}]""", SocketPacket.Event("with an id", empty))
        check("""430[{"ok":true}]""", SocketPacket.Ack(0, json("ok" to true)))
        check("""4312[{"ok":true}]""", SocketPacket.Ack(12, json("ok" to true)))
        check("4312[]", SocketPacket.Ack(12, empty))
    }

    @Test
    fun `leaves alone what it does not know`() {
        for (frame in listOf("", "3", "5", "6", "7", "4", "42", "42{}", "42[1]", "42[", "43", "43[", "4399999999999[]", "0", "0{}", "45", "bAQID")) {
            check(frame, SocketPacket.Unknown)
        }
    }

    @Test
    fun `writes what the app sends`() {
        assertEquals(
            """40{"token":"t","proto":2,"build":"android-1.0.0(1)"}""",
            SocketPacket.connect(json("token" to "t", "proto" to 2, "build" to "android-1.0.0(1)")),
        )
        assertEquals("""427["game:sync",{"ref":"c1"}]""", SocketPacket.event("game:sync", json("ref" to "c1"), 7))
        assertEquals("3", SocketPacket.PONG)
        assertEquals("41", SocketPacket.DISCONNECT)
    }
}
