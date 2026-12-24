import Foundation
import Testing

@testable import RCData

@Suite("Models")
struct ModelTests {
    static let me = """
        {"user":{"ref":"cmh2k3l4m0001abcd1234efgh","code":"KNIGHT88","name":"knightowl_88","email":"k@example.test","avatarUrl":null,
        "role":"user","onboarded":true,"ratingLabel":"Blitz 1184","timeZone":"Europe/Berlin","somethingNew":1},
        "entitlement":{"state":"trial","member":true,"entitled":true,"paywall":true,"planKey":"monthly","interval":"month","priceCents":500,
        "status":"active","currentPeriodEnd":"2026-12-30T10:00:00Z","cancelAtPeriodEnd":false,
        "trial":{"active":true,"used":true,"endsAt":"2026-12-30T10:00:00.123Z","daysLeft":6,"eligible":false},"paymentIssue":null,"hasBillingPortal":true},
        "flags":{"home":true,"coach":false},"buildId":"abc",
        "onboarding":{"step":"teleport","done":true,"ratingBand":"r1200_1600","ratingBandSource":null,"initialRating":1184,"goals":["stop_blundering","fly"],"dailyMinutes":10,"onboardedAt":null},
        "accounts":[{"provider":"chesscom","username":"knightowl_88","status":"syncing","lastSyncAt":null}],"import":null,"badges":{"bankDue":4,"trainDot":true}}
        """

    @Test("GET /api/me, with fields and values this build does not know")
    func me() throws {
        let me = try JSONDecoder.rc().decode(Me.self, from: Data(Self.me.utf8))
        #expect(me.user.ratingLabel == "Blitz 1184")
        #expect(me.entitlement.state == .trial)
        #expect(me.entitlement.trial.endsAt?.rcISO == "2026-12-30T10:00:00.123Z")
        #expect(me.entitlement.currentPeriodEnd?.rcISO == "2026-12-30T10:00:00.000Z")
        #expect(me.onboarding?.step == .unknown)
        #expect(me.onboarding?.goals == [.stopBlundering, .unknown])
        #expect(me.accounts?.first?.status == .syncing)
        #expect(me.badges?.trainDot == true)
        #expect(try JSONDecoder.rc().decode(Me.self, from: JSONEncoder.rc().encode(me)) == me)
    }

    /// `reasonFor()` in `apps/web/lib/auth/membership.ts`.
    @Test("why somebody meets the paywall")
    func paywallReasons() {
        func e(_ state: MembershipState, used: Bool, eligible: Bool, plan: PlanKey? = nil, issue: PaymentIssue.State? = nil) -> PaywallReason {
            Entitlement(
                state: state, member: false, entitled: false, planKey: plan, trial: TrialState(active: false, used: used, eligible: eligible),
                paymentIssue: issue.map { PaymentIssue(state: $0, accessEndsAt: .distantPast, accessEndsAtLabel: "Nov 12") }
            ).paywallReason
        }
        #expect(e(.none, used: false, eligible: true) == .trialAvailable)
        #expect(e(.none, used: false, eligible: false) == .trialUsed)
        #expect(e(.paused, used: true, eligible: false) == .paused)
        #expect(e(.lapsed, used: true, eligible: false) == .trialUsed)
        #expect(e(.lapsed, used: true, eligible: false, plan: .monthly) == .expired)
        #expect(e(.lapsed, used: true, eligible: false, plan: .monthly, issue: .expired) == .paymentFailed)
    }

    @Test("a 402 names the paywall's reason")
    func paywallError() {
        let e = APIError(code: .subscriptionRequired, status: 402, details: ["reason": "paused", "upgradeUrl": "/settings/membership"])
        #expect(e.paywallReason == .paused)
        #expect(APIError(code: .subscriptionRequired, status: 402, details: ["reason": "later"]).paywallReason == .trialAvailable)
        #expect(APIError(code: .paymentUpdateRequired, status: 402).paywallReason == .paymentFailed)
        #expect(APIError(code: .notFound, status: 404).paywallReason == nil)
    }

    @Test("any JSON keeps its shape")
    func json() throws {
        let text = #"{"a":[1,2.5,"x",true,null],"b":{"c":-9007199254740991}}"#
        let v = try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
        #expect(v["a"]?.arrayValue == [1, 2.5, "x", true, nil])
        #expect(v["b"]?["c"]?.intValue == -9_007_199_254_740_991)
        #expect(try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(v)) == v)
    }
}

@Suite("Preferences")
struct PreferencesTests {
    private func read(_ json: String) throws -> Preferences { try JSONDecoder.rc().decode(Preferences.self, from: Data(json.utf8)) }

    @Test("an empty document is all defaults")
    func empty() throws { #expect(try read("{}") == Preferences()) }

    @Test("an unknown value falls back, its neighbours stay")
    func unknown() throws {
        let p = try read(#"{"v":1,"board":{"theme":"neon","coords":"outside","lastMove":"yes"},"sound":{"volume":400},"play":{"tc":"5+3","botStrength":1100,"colorBot":"black"},"new":{}}"#)
        #expect(p.board.theme == .graphite)
        #expect(p.board.coords == .outside)
        #expect(p.board.lastMove)
        #expect(p.sound.volume == 100)
        #expect(p.play.tc == .m5i3)
        #expect(p.play.botStrength == nil)
        #expect(p.play.colorBot == .black)
    }

    @Test("written and read back")
    func roundTrip() throws {
        var p = Preferences()
        p.board.theme = .sage
        p.appearance.motion = .reduce
        p.notifications[.challenge].email = true
        p.notifications.quietHoursEnabled = false
        p.play.lastTab = .friend
        #expect(try JSONDecoder.rc().decode(Preferences.self, from: JSONEncoder.rc().encode(p)) == p)
    }

    @Test("unset hub choices are not sent as null")
    func noNulls() throws {
        let v = try JSONValue(encoding: Preferences())
        #expect(v["play"] == .object([:]))
        #expect(v["notifications"]?["quietHours"] == ["enabled": true, "start": "22:00", "end": "08:00"])
    }
}

@Suite("App configuration")
struct AppConfigTests {
    static var info: [String: Any] { [
        "RCEnvironment": "dev", "RCAPIBaseURL": "https://dev.example.test", "RCSocketURL": "wss://ws.example.test",
        "RCClerkPublishableKey": "pk_test_abc", "RCLinkHosts": "dev.example.test  www.Example.test", "RCURLScheme": "replaychess",
        "RCStorePurchases": "YES", "RCSentryDSN": "", "RCPostHogKey": " ", "CFBundleIdentifier": "tech.playchess.app",
        "CFBundleShortVersionString": "1.2.3", "CFBundleVersion": "45",
    ] }

    @Test func reads() throws {
        let c = try AppConfig(info: Self.info)
        #expect(c.environment == .dev)
        #expect(c.linkHosts == ["dev.example.test", "www.example.test"])
        #expect(c.storePurchasesEnabled)
        #expect(c.sentryDSN == nil)
        #expect(c.postHogKey == nil)
        #expect(c.clientHeader == "ios/1.2.3 (45)")
        #expect(c.webURL("/privacy").absoluteString == "https://dev.example.test/privacy")
    }

    @Test("a broken build stops at once", arguments: [
        ("RCAPIBaseURL", "http://dev.example.test", AppConfigError.invalid("RCAPIBaseURL")),
        ("RCAPIBaseURL", "https:", .invalid("RCAPIBaseURL")),
        ("RCSocketURL", "", .missing("RCSocketURL")),
        ("RCClerkPublishableKey", "$(RC_CLERK_PUBLISHABLE_KEY)", .invalid("RCClerkPublishableKey")),
    ])
    func broken(key: String, value: String, error: AppConfigError) {
        var info = Self.info
        info[key] = value
        #expect(throws: error) { try AppConfig(info: info) }
    }

    @Test func launchOptions() {
        let o = LaunchOptions(arguments: ["app", "-RCFixtures", "member", "-RCRoute", "/train/bank", "-NSFoo", "YES"])
        #expect(o == LaunchOptions(fixtures: "member", route: "/train/bank"))
        #expect(LaunchOptions(arguments: ["app", "-RCFixtures", "-RCRoute", "/play"]) == LaunchOptions(route: "/play"))
        #expect(!LaunchOptions(arguments: ["app"]).usesFixtures)
        #expect(LaunchOptions(arguments: ["app", "-RCServer", "local"], environment: ["RC_SERVER": "dev"]).server == "local")
    }
}
