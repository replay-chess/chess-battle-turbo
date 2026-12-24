import RCData
import Testing

@testable import ReplayChessApp

@Suite("Root screen")
struct RootScreenTests {
    private func me(_ viewer: FixtureViewer) -> Me { viewer.me! }

    @Test("what fills the window")
    func table() {
        #expect(RootScreen(RootInputs(session: .restoring)) == .launching)
        #expect(RootScreen(RootInputs(session: .signedOut)) == .signedOut)
        #expect(RootScreen(RootInputs(session: .signedIn)) == .launching)
        #expect(RootScreen(RootInputs(session: .signedIn, loadFailed: true)) == .unreachable)
        #expect(RootScreen(RootInputs(session: .signedIn, me: me(.member))) == .main)
        #expect(RootScreen(RootInputs(session: .signedIn, me: me(.member), loadFailed: true)) == .main)
        #expect(RootScreen(RootInputs(session: .signedIn, me: me(.onboarding))) == .onboarding(.welcome))
    }

    @Test("a declined plan is a wish of one person on this device")
    func declined() {
        var viewer = me(.onboarding)
        viewer.onboarding?.step = .plan
        #expect(RootScreen(RootInputs(session: .signedIn, me: viewer)) == .onboarding(.plan))
        #expect(RootScreen(RootInputs(session: .signedIn, me: viewer, planDeclinedBy: ["somebody"])) == .onboarding(.plan))
        #expect(RootScreen(RootInputs(session: .signedIn, me: viewer, planDeclinedBy: [viewer.user.ref])) == .main)
    }

    @Test("an old build and planned work cover everything else")
    func covers() {
        #expect(RootScreen(RootInputs(session: .signedIn, me: me(.member), updateRequired: true, closedForMaintenance: true)) == .updateRequired)
        #expect(RootScreen(RootInputs(session: .restoring, closedForMaintenance: true)) == .maintenance)
    }
}
