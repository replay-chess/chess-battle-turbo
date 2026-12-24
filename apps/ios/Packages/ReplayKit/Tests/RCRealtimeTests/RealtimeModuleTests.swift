import Testing

@testable import RCRealtime

@Suite("Realtime module")
struct RealtimeModuleTests {
    @Test("the handshake sends the number 2")
    func proto() { #expect(RealtimeModule.protocolVersion == 2) }
}
