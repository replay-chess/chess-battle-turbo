import Testing

@testable import RCRealtime

/// Port of apps/web/lib/realtime/serverClock.test.ts.
@Suite("The server's clock")
struct ServerClockTests {
    @Test("one sample sets the offset, half the round trip counts") func first() {
        let clock = SyncedServerClock(time: ManualTime(0))
        clock.sample(sentAt: 1_000, server: 6_100, receivedAt: 1_200)
        #expect(clock.offset == 5_000)
        #expect(clock.milliseconds == 5_000)
    }

    @Test("later samples move it by a fifth") func smooth() {
        let clock = SyncedServerClock(time: ManualTime(0))
        clock.sample(sentAt: 0, server: 1_000, receivedAt: 0)
        clock.sample(sentAt: 0, server: 2_000, receivedAt: 0)
        #expect(clock.offset == 1_200)
    }

    @Test("a snapshot's time counts only until the first sample") func seed() {
        let clock = SyncedServerClock(time: ManualTime(0))
        clock.seed(serverNow: 10_000, sentAt: 0, receivedAt: 100)
        #expect(clock.offset == 9_950)
        clock.sample(sentAt: 0, server: 500, receivedAt: 0)
        clock.seed(serverNow: 99_999, sentAt: 0, receivedAt: 0)
        #expect(clock.offset == 500)
    }

    @Test("it goes on with the device's time") func ticks() {
        let time = ManualTime(1_000)
        let clock = SyncedServerClock(time: time)
        clock.sample(sentAt: 1_000, server: 3_000, receivedAt: 1_000)
        time.jump(250)
        #expect(clock.milliseconds == 3_250)
    }
}
