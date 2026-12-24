import RCData
import Testing

@testable import RCRealtime

@Suite("Socket frames")
struct SocketFrameTests {
    @Test("reads the nine frames")
    func read() {
        #expect(SocketFrame(#"0{"sid":"a","upgrades":[],"pingInterval":10000,"pingTimeout":8000,"maxPayload":16384}"#)
            == .open(pingInterval: 10_000, pingTimeout: 8_000, maxPayload: 16_384))
        #expect(SocketFrame("1") == .close)
        #expect(SocketFrame("2") == .ping(""))
        #expect(SocketFrame("2probe") == .ping("probe"))
        #expect(SocketFrame("3") == .pong(""))
        #expect(SocketFrame(#"40{"sid":"b"}"#) == .connect(["sid": "b"]))
        #expect(SocketFrame("41") == .disconnect)
        #expect(SocketFrame(#"42["session:hello",{"useq":0}]"#) == .event(name: "session:hello", payload: ["useq": 0], id: nil))
        #expect(SocketFrame(#"4217["game:move",{"ply":3}]"#) == .event(name: "game:move", payload: ["ply": 3], id: 17))
        #expect(SocketFrame(#"430[{"ok":true,"s":1.5}]"#) == .ack(id: 0, payload: ["ok": true, "s": 1.5]))
        #expect(SocketFrame(#"43[{"ok":true}]"#) == nil)
        #expect(SocketFrame(#"44{"message":"unauthorized","data":{"code":"unauthorized"}}"#)
            == .refused(message: "unauthorized", data: ["code": "unauthorized"]))
    }

    @Test("an event without a payload and an empty answer") func empty() {
        #expect(SocketFrame(#"42["tick"]"#) == .event(name: "tick", payload: .null, id: nil))
        #expect(SocketFrame("435[]") == .ack(id: 5, payload: .null))
    }

    @Test("ignores what this protocol does not use", arguments: ["", "5", "4", "46", "42", "42{}", "42[1]", "40", "451-[]", "b4AAA", "0nonsense"])
    func odd(_ text: String) {
        let frame = SocketFrame(text)
        #expect(text == "40" ? frame == .connect(.null) : frame == nil)
    }

    @Test("writes what the server reads") func write() {
        #expect(SocketFrame.connect(["token": "t", "proto": 2, "build": "ios-1.0(1)"]).text == #"40{"build":"ios-1.0(1)","proto":2,"token":"t"}"#)
        #expect(SocketFrame.event(name: "a:b", payload: ["path": "/x", "n": 1_798_137_000_000], id: 4).text
            == #"424["a:b",{"n":1798137000000,"path":"/x"}]"#)
        #expect(SocketFrame.pong("").text == "3")
        #expect(SocketFrame.disconnect.text == "41")
    }

    @Test("names with letters outside ASCII survive") func unicode() {
        let frame = SocketFrame.event(name: "x", payload: ["name": "Kasparov’s Immortal ♘"], id: 1)
        #expect(SocketFrame(frame.text) == frame)
    }
}
