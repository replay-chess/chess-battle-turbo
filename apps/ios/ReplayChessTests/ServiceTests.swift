import Foundation
import Nuke
import RCChess
import RCData
import RCRealtime
import Testing

@testable import ReplayChessApp

@Suite("App services")
struct ServiceTests {
    @Test("the payload of a notification")
    func payload() {
        let aps: [AnyHashable: Any] = ["aps": ["alert": "x"], "rc": ["v": 1, "id": "c1", "kind": "REVIEW_READY", "url": "/review/c2", "sig": "s"]]
        #expect(PushPayload(aps)?.url == "/review/c2")
        #expect(PushPayload(aps)?.kind == "REVIEW_READY")
        #expect(PushPayload(["aps": ["alert": "x"]]) == nil)
        #expect(PushPayload(["rc": ["id": "c1"]]) == nil)
    }

    @Test("an error report has codes and nothing a person typed")
    func reports() throws {
        let api = try #require(ReportableError(APIError(code: .internal, status: 500, message: "for bob@example.test", requestID: "r1")))
        #expect(api.code == "internal")
        #expect(api.requestID == "r1")
        #expect(!"\(api.error) \(api.error.userInfo)".contains("bob"))
        let other = try #require(ReportableError(NSError(domain: "D", code: 7, userInfo: [NSLocalizedDescriptionKey: "bob"])))
        #expect(other.error.userInfo.isEmpty)
    }

    @Test("no connection and a cancelled task are not faults")
    func silent() {
        #expect(ReportableError(APIError(code: .offline)) == nil)
        #expect(ReportableError(APIError(code: .cancelled)) == nil)
        #expect(ReportableError(CancellationError()) == nil)
    }

    @MainActor @Test("the phone keeps upright, wide windows get the rail")
    func layout() {
        #expect(!ShellLayout.isWide(CGSize(width: 402, height: 874)))
        #expect(!ShellLayout.isWide(CGSize(width: 834, height: 1210)))
        #expect(ShellLayout.isWide(CGSize(width: 1210, height: 834)))
        #expect(ShellLayout.isWide(CGSize(width: 904, height: 640)))
        #expect(!ShellLayout.isWide(CGSize(width: 1024, height: 1366)))
    }

    @MainActor @Test("a finished launch in fixture mode opens the asked route")
    func launch() async throws {
        let config = try AppConfig(info: Bundle.main.infoDictionary ?? [:])
        let options = LaunchOptions(arguments: ["app", "-RCFixtures", "member", "-RCRoute", "/train/bank"])
        let app = AppModel(config: config, options: options, parts: Composition.parts(config: config, options: options, push: PushCenter()), push: PushCenter())
        #expect(app.navigator.root == .launching)
        for _ in 0..<2000 where app.services.session.me == nil { try await Task.sleep(for: .milliseconds(5)) }
        app.updateRoot()
        #expect(app.navigator.root == .main)
        #expect(app.navigator.topRoute == .mistakeBank())
        #expect(!app.showsBanner(for: "/train/bank"))
        #expect(app.showsBanner(for: "/home"))
        app.openPush(path: "/api/nothing")
        #expect(app.navigator.topRoute == .home)
    }

    @MainActor @Test("fixture mode has every service: engine, socket, frozen clock, pictures, notifications")
    func fixtureServices() async throws {
        let config = try AppConfig(info: Bundle.main.infoDictionary ?? [:])
        let options = LaunchOptions(fixtures: "member-default")
        let app = AppModel(config: config, options: options, parts: Composition.parts(config: config, options: options, push: PushCenter()), push: PushCenter())
        let services = app.services
        // The socket is a part of the session: it can be live a moment before the person is known to everybody.
        for _ in 0..<2000 where services.realtime.status != .live || services.session.me == nil { try await Task.sleep(for: .milliseconds(5)) }
        #expect(services.realtime.status == .live)
        #expect(services.session.isMember)

        let mate = EngineSearch(startFEN: "6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1", nodes: 20_000)
        #expect(try await services.engine.search(mate).first?.uci == "a1a8")

        let now = services.clock.nowMs
        try await Task.sleep(for: .milliseconds(20))
        #expect(services.clock.nowMs == now)
        #expect(services.clock.now == Date(rcISO: "2026-12-24T18:30:00Z"))

        let avatar = try #require(services.session.me?.user.avatarUrl.flatMap(URL.init(string:)))
        #expect(avatar.scheme == "fixture")
        #expect(try await ImagePipeline.shared.image(for: avatar).size.width > 0)
        #expect(await services.push.enable() == .allowed)

    }

    @MainActor @Test("a challenge stays a minute with its button; in a game it is only told, and somebody else sees none of it")
    func notices() async throws {
        let config = try AppConfig(info: Bundle.main.infoDictionary ?? [:])
        let options = LaunchOptions(fixtures: "member-default")
        let app = AppModel(config: config, options: options, parts: Composition.parts(config: config, options: options, push: PushCenter()), push: PushCenter())
        for _ in 0..<2000 where app.services.session.me == nil { try await Task.sleep(for: .milliseconds(5)) }
        app.updateRoot()
        await app.viewerChanged("ref_a")
        app.navigator.open(.home)
        let challenge = UserNotice(id: "chl:K3:invited", text: "Vera challenges you", action: .init(title: "Accept", route: .join(code: "K3")), seconds: 60)
        app.show(UserNotice(id: "export:1", kind: .success, text: "Your data export is ready"))
        app.show(challenge)
        #expect(app.toasts.current?.id == "export:1")
        #expect(app.toasts.waiting.map(\.id) == ["chl:K3:invited"])
        #expect(app.toasts.waiting.first?.duration == 60)
        app.toasts.dismiss()
        app.toasts.current?.action?.run()
        #expect(app.navigator.topRoute == .join(code: "K3"))

        app.toasts.dismissAll()
        app.navigator.open(.game(ref: "g1"))
        app.show(challenge)
        #expect(app.toasts.current?.action == nil)
        #expect(app.toasts.current?.duration == 3)
        app.show(UserNotice(id: "export:2", kind: .success, text: "Another"))
        await app.viewerChanged(nil)
        #expect(app.toasts.current == nil && app.toasts.waiting.isEmpty)
    }

    @Test("the local server changes the address of the API and nothing else")
    func server() throws {
        var config = try AppConfig(info: Bundle.main.infoDictionary ?? [:])
        #expect(try config.using(server: nil) == config)
        let local = try config.using(server: LaunchOptions(arguments: ["app", "-RCServer", "local"]).server)
        #expect(local.apiBase.absoluteString == "http://localhost:3100")
        config.apiBase = local.apiBase
        #expect(local == config)
        #expect(LaunchOptions(arguments: ["app"], environment: ["RC_SERVER": "local"]).server == "local")
        #expect(throws: AppConfigError.self) { try config.using(server: "production") }
    }
}
