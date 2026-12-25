import Foundation
import RCData
import RCDesign
import RCRealtime
import Testing

@testable import ReplayChessApp

@Suite("Words about planned work")
struct NoticeTextTests {
    private let india = TimeZone(identifier: "Asia/Kolkata")!
    private let start = Date(rcISO: "2026-11-20T14:00:00Z")!

    private func notice(_ mode: SystemNotice.Mode, _ affects: [SystemNotice.Area] = [.all], minutes: Double = 60) -> SystemNotice {
        SystemNotice(id: "n1", mode: mode, startsAt: start, endsAt: start + minutes * 60, message: "New servers.", affects: affects)
    }

    @Test("scheduled: a day before, in the person's day")
    func scheduled() {
        #expect(NoticeText.banner(notice(.scheduled), now: start - 25 * 3600, zone: india) == nil)
        let tomorrow = NoticeText.banner(notice(.scheduled), now: start - 23 * 3600, zone: india)
        #expect(tomorrow?.text == "Scheduled maintenance tomorrow at 14:00 UTC (19:30 your time). Games in progress will resume.")
        #expect(tomorrow?.canDismiss == true)
        #expect(tomorrow?.key == "n1:scheduled")
        #expect(NoticeText.banner(notice(.scheduled), now: start - 3600, zone: .gmt)?.text
            == "Scheduled maintenance today at 14:00 UTC. Games in progress will resume.")
        #expect(NoticeText.day(start, now: start - 3 * 86400, zone: .gmt) == "on Fri 20 Nov")
        #expect(NoticeText.banner(notice(.scheduled), now: start + 7200, zone: .gmt) == nil)
    }

    @Test("active: what is paused, and it cannot be closed", arguments: [
        ([SystemNotice.Area.all], "ReplayChess is getting an upgrade."),
        ([.online], "Online play is paused for maintenance."),
        ([.coach], "The coach is paused for maintenance."),
        ([.import], "Game imports are paused for maintenance."),
        ([.online, .coach, .import], "Online play, the coach and game imports are paused for maintenance."),
    ])
    func active(areas: [SystemNotice.Area], text: String) {
        let banner = NoticeText.banner(notice(.active, areas), now: start, zone: india)
        #expect(banner?.text == "\(text) Back around 15:00 UTC (20:30 your time).")
        #expect(banner?.canDismiss == false)
        #expect(banner?.kind == .warn)
    }

    @Test("the good news stays ten minutes, and an unknown notice says nothing")
    func rest() {
        #expect(NoticeText.banner(notice(.resolved), now: start + 65 * 60)?.text == "Maintenance is over. Everything is back.")
        #expect(NoticeText.banner(notice(.resolved), now: start + 71 * 60) == nil)
        #expect(NoticeText.banner(notice(.unknown), now: start) == nil)
        #expect(NoticeText.banner(notice(.active, [.unknown]), now: start) == nil)
        #expect(NoticeText.banner(nil, now: start) == nil)
    }

    @Test("the countdown")
    func countdown() {
        #expect(NoticeText.left(42 * 60) == "42:00")
        #expect(NoticeText.left(8.2) == "00:09")
        #expect(NoticeText.left(3900) == "1:05:00")
        #expect(NoticeText.left(-3) == "00:00")
        #expect(NoticeText.share(notice(.active), now: start + 15 * 60) == 0.25)
        #expect(NoticeText.share(notice(.active, minutes: 0), now: start) == 1)
    }
}

@Suite("What a failure says")
struct FailureTextTests {
    @Test("by the kind of error")
    func words() {
        func text(_ code: APIErrorCode, _ status: Int? = nil, retryAfter: Duration? = nil, attempts: Int = 1, isOffline: Bool = false) -> FailureText {
            FailureText(
                APIError(code: code, status: status, retryAfter: retryAfter), object: "Your Account", attempts: attempts, isOffline: isOffline)
        }
        #expect(text(.offline).title == "Needs a Connection")
        #expect(text(.internal, 500, isOffline: true).title == "Needs a Connection")
        #expect(text(.timeout).art == .offline)
        #expect(text(.internal, 500).message == "Trying again usually fixes it.")
        #expect(text(.internal, 500, attempts: 2).message == "Still not working. Try again in a minute.")
        #expect(text(.rateLimited, 429, retryAfter: .seconds(12)).waits == .seconds(12))
        #expect(text(.rateLimited, 429).waits == .seconds(30))
        #expect(text(.internal, 500).waits == nil)
    }
}

@MainActor @Suite("The question about notifications")
struct NotificationAskTests {
    private let defaults = UserDefaults(suiteName: "ask-\(UUID().uuidString)")!
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let day: TimeInterval = 86400

    @Test("comes up by itself once on a device, and not for 30 days after Not Now")
    func rules() {
        let ask = NotificationAsk(defaults: defaults)
        #expect(ask.allows(.reviewComplete, permission: .notDetermined, now: now))
        #expect(!ask.allows(.reviewComplete, permission: .denied, now: now))
        #expect(!ask.allows(.bankAdd, permission: .allowed, now: now))
        ask.refused(now: now)
        #expect(!ask.allows(.bankAdd, permission: .notDetermined, now: now + 29 * day))
        #expect(ask.allows(.bankAdd, permission: .notDetermined, now: now + 30 * day))
        ask.shown(.bankAdd)
        #expect(!ask.allows(.reviewComplete, permission: .notDetermined, now: now + 90 * day))
        // Somebody pressed a button.
        #expect(ask.allows(.challenge, permission: .notDetermined, now: now))
        #expect(!ask.allows(.challenge, permission: .denied, now: now))
        #expect(ask.allows(.settings, permission: .denied, now: now))
    }

    @Test("says when the first reminder comes")
    func confirmation() {
        let london = TimeZone(identifier: "Europe/London")!
        let now = Date(rcISO: "2026-12-24T18:30:00Z")!
        #expect(NotificationAsk.confirmation(next: now + 1800, now: now, zone: london) == "Reminders are on. Next one today at 19:00.")
        #expect(NotificationAsk.confirmation(next: now + 1800 + day, now: now, zone: london) == "Reminders are on. Next one tomorrow at 19:00.")
        #expect(NotificationAsk.confirmation(next: nil, now: now, zone: london) == "Push is on for this device.")
    }
}

/// The app's state in fixture mode: the real stores above recorded answers.
@MainActor @Suite("App model")
struct AppModelTests {
    private let config = AppConfig(
        environment: .dev, apiBase: URL(string: "https://replaychess.invalid")!, socketURL: URL(string: "wss://replaychess.invalid")!,
        clerkPublishableKey: "", linkHosts: ["replaychess.invalid"], urlScheme: "replaychess", storePurchasesEnabled: false,
        bundleID: "invalid", version: "1.0.0", build: "1")

    private func app(_ scenario: String, asksConsent: Bool = false) async throws -> AppModel {
        try await parts(scenario, asksConsent: asksConsent).app
    }

    private func parts(_ scenario: String, asksConsent: Bool = false) async throws -> (app: AppModel, data: FixtureData) {
        let data = try FixtureData(scenario, config: config, speed: 1000)
        if asksConsent { data.layer.prefs.updateDevice { $0.consent = nil } }
        let services = AppServices(data, realtime: RealtimeConnection.fixtures(scenario), push: FixturePush())
        let app = AppModel(
            config: config, options: LaunchOptions(fixtures: scenario), parts: AppParts(services: services, data: data.layer),
            push: PushCenter(), defaults: UserDefaults(suiteName: "app-\(UUID().uuidString)")!)
        await data.started()
        for _ in 0..<200 where services.system.notice == nil && services.system.updateAvailable == nil && services.system.updateRequired == nil {
            try await Task.sleep(for: .milliseconds(5))
            if !["maintenance", "maintenance-soon", "update-available", "update-required"].contains(scenario) { break }
        }
        app.updateRoot()
        return (app, data)
    }

    private func until(_ condition: () -> Bool) async throws {
        for _ in 0..<600 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(condition())
    }

    @Test("a session that ends by itself: the sheet, and the way back to the same screen", arguments: [true, false])
    func ended(keepsPlace: Bool) async throws {
        let (app, data) = try await parts("member-default")
        let ref = try #require(app.services.session.me?.user.ref)
        app.navigator.open(.mistakeBank())
        try await data.auth.signOut()
        try await until { app.services.session.state == .signedOut }
        app.updateRoot()
        #expect(app.navigator.root == .signedOut)
        #expect(app.ended == EndedSession(ref: ref, route: .mistakeBank()))
        #expect(app.ended?.title == "Mistake Bank")
        app.closeEndedSession(keepsPlace: keepsPlace)
        #expect(app.ended == nil)
        data.auth.signIn(as: ref)
        try await until { app.services.session.me != nil }
        app.updateRoot()
        #expect(app.navigator.root == .main)
        #expect(app.navigator.topRoute == (keepsPlace ? .mistakeBank() : .home))
        // It is used once.
        app.navigator.switchTab(.home)
        app.updateRoot()
        #expect(app.navigator.topRoute == .home)
    }

    @Test("a link that waits for the sign-in is more than the old place")
    func linkBeforePlace() async throws {
        let (app, data) = try await parts("member-default")
        let ref = try #require(app.services.session.me?.user.ref)
        app.navigator.open(.mistakeBank())
        try await data.auth.signOut()
        try await until { app.services.session.state == .signedOut }
        app.updateRoot()
        app.open(URL(string: "replaychess://games")!)
        data.auth.signIn(as: ref)
        try await until { app.services.session.me != nil }
        app.updateRoot()
        #expect(app.navigator.topRoute.name == "games")
        #expect(app.ended == nil)
    }

    @Test("planned work closes the app, and what works offline stays within reach")
    func maintenance() async throws {
        let app = try await app("maintenance")
        #expect(app.navigator.root == .maintenance)
        // The scenario refuses `/api/me` too: a person who is not known here has no way past.
        app.useOffline(.play(PlayHubLink(tab: .bot)))
        #expect(app.navigator.root != .maintenance)
    }

    @Test("work that comes later is a line that can be closed")
    func scheduled() async throws {
        let app = try await app("maintenance-soon")
        #expect(app.navigator.root == .main)
        let banner = try #require(app.noticeBanner)
        #expect(banner.text.hasPrefix("Scheduled maintenance"))
        app.dismiss(banner)
        #expect(app.noticeBanner == nil)
    }

    @Test("an old build stops, a newer one is offered once")
    func versions() async throws {
        #expect(try await app("update-required").navigator.root == .updateRequired)
        let app = try await app("update-available")
        #expect(app.navigator.root == .main)
        #expect(app.newVersion?.name == "9.1.0")
        app.dismissNewVersion()
        #expect(app.newVersion == nil)
    }

    @Test("nothing covers a game that is being played")
    func inGame() async throws {
        let app = try await app("member-default")
        app.navigator.open(.game(ref: "cmh2k3l4m0001abcd1234efgh"))
        #expect(app.navigator.isShowingGame)
        #expect(!app.rootInputs.closedForMaintenance)
        #expect(!app.rootInputs.updateRequired)
    }

    @Test("signing out goes to the sign-in screen without a word")
    func signOut() async throws {
        let app = try await app("member-default")
        app.navigator.open(.mistakeBank())
        await app.services.session.signOut()
        app.updateRoot()
        #expect(app.navigator.root == .signedOut)
        #expect(app.ended == nil)
    }

    @Test("the place of the last run comes back, unless the person closed the app", arguments: [false, true])
    func place(closedByHand: Bool) async throws {
        let app = try await app("member-default")
        app.navigator.open(.mistakeBank())
        app.savePlace()
        if closedByHand { app.forgetPlace() }
        let next = AppModel(
            config: config, options: LaunchOptions(fixtures: "member-default"), parts: AppParts(services: app.services),
            push: PushCenter())
        next.updateRoot()
        #expect(next.navigator.topRoute == (closedByHand ? .home : .mistakeBank()))
        // Once: a later change of the session does not bring it back.
        next.navigator.switchTab(.home)
        next.updateRoot()
        #expect(next.navigator.topRoute == .home)
    }
}
