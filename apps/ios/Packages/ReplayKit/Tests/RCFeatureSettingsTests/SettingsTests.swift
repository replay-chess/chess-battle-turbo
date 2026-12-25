import CryptoKit
import Foundation
import RCData
import RCTestSupport
import Testing

@testable import RCFeatureSettings

@MainActor
@Suite("Confirming that it is the person")
struct StepUpTests {
    private func until(_ done: @MainActor () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(5)) }
    }

    @Test("the question comes only when it is needed; the work runs again with a new token")
    func confirms() async throws {
        let security = FixtureAccountSecurity()
        let stepUp = StepUp(security: security)
        var tries = 0
        let work = Task { () -> Int in
            try await stepUp.run("change your password") {
                tries += 1
                try await security.savePassword(current: "correct horse", new: "a longer one")
                return tries
            }
        }
        await until { stepUp.isAsking }
        #expect(stepUp.isAsking && stepUp.action == "change your password")
        await stepUp.begin()
        await stepUp.choose(.password)
        stepUp.secret = "wrong"
        await stepUp.confirm()
        #expect(stepUp.problem != nil && stepUp.isAsking)
        stepUp.secret = "correct horse"
        await stepUp.confirm()
        // The sheet reports that it is gone.
        await until { !stepUp.isAsking }
        stepUp.closed()
        #expect(try await work.value == 2)
        #expect(security.renewals == 1)
    }

    @Test("closing the question changes nothing")
    func cancels() async throws {
        let security = FixtureAccountSecurity()
        let stepUp = StepUp(security: security)
        let work = Task { try await stepUp.run("change your email address") { try await security.startEmailChange(to: "new@example.com") } }
        await until { stepUp.isAsking }
        stepUp.isAsking = false
        stepUp.closed()
        await #expect(throws: SecurityFailure.cancelled) { try await work.value }
        #expect(security.methods.email == "maya@example.com")
    }
}

@MainActor
@Suite("Changing the way to sign in")
struct SignInTests {
    @Test("Clerk names the shortest password that it takes")
    func shortest() {
        let long = SecurityFailure(code: "form_password_length_too_short", words: "Passwords must be 15 characters or more.")
        #expect(long == .shortPassword(15))
        #expect(PasswordSheet.problem(for: long).text == "Use at least 15 characters.")
        #expect(SecurityFailure(code: "form_password_length_too_short") == .shortPassword(nil))
        #expect(PasswordSheet.check(new: "12345678", repeated: "12345678") == nil)
        #expect(PasswordSheet.check(new: "12345678", repeated: "12345678", least: 15)?.text == "Use at least 15 characters.")
    }

    @Test("a question that could not be asked can be asked again")
    func again() async {
        let security = UnreachableSecurity()
        let stepUp = StepUp(security: security)
        await stepUp.begin()
        #expect(stepUp.stage == nil && stepUp.problem != nil)
        security.isReachable = true
        await stepUp.begin()
        #expect(stepUp.factor == .password && stepUp.problem == nil)
    }

    private final class UnreachableSecurity: AccountSecurity {
        var isReachable = false
        let methods = SignInMethods()
        func beginStepUp() async throws(SecurityFailure) -> StepUpStage {
            if !isReachable { throw .offline }
            return .first([.password])
        }
        func sendCode(for factor: StepUpFactor, second: Bool) async throws(SecurityFailure) {}
        func confirm(_ factor: StepUpFactor, second: Bool, with secret: String) async throws(SecurityFailure) -> StepUpStage { .done }
        func renewToken() async {}
        func startEmailChange(to email: String) async throws(SecurityFailure) {}
        func resendEmailCode() async throws(SecurityFailure) {}
        func confirmEmailChange(code: String) async throws(SecurityFailure) {}
        func savePassword(current: String?, new: String) async throws(SecurityFailure) {}
    }
}

/// The fixtures, but the account can be deleted once the person has confirmed that it is them.
private actor DeletionServer: APIClientProtocol {
    private let fixtures: any APIClientProtocol
    private(set) var asked: [String] = []

    init(_ fixtures: any APIClientProtocol) { self.fixtures = fixtures }

    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        guard request.method == .delete, request.path == "/api/me" else { return try await fixtures.send(request) }
        let body = request.body.flatMap { try? JSONEncoder().encode($0) } ?? Data()
        asked.append(String(decoding: body, as: UTF8.self))
        if asked.count == 1 { throw APIError(code: .reverificationRequired, status: 403) }
        let done = Data(#"{"deleted":true,"emailMasked":"m•••@example.com"}"#.utf8)
        guard let answer = try? JSONDecoder().decode(Value.self, from: done) else { throw APIError(code: .internal) }
        return APIResponse(value: answer)
    }

    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { try await fixtures.data(request) }
    nonisolated func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> { fixtures.events(request) }
}

@MainActor
@Suite("Deleting an account")
struct DeleteAccountTests {
    @Test("the exact username, a confirmation, Apple's code; then the person is signed out")
    func deletes() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = DeletionServer(fixtures.api)
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let security = FixtureAccountSecurity()
        security.methods.providers.append(.init(name: "Apple", email: "maya@example.com"))
        let model = DeleteAccountModel(services: services, security: security, farewell: .zero, askApple: { .code("apple-code") })
        await model.load()
        let name = try #require(model.preview?.username)
        #expect(!model.matches && !model.needsUsername)
        model.typed = name.uppercased()
        #expect(!model.matches)
        await model.delete()
        #expect(await server.asked.isEmpty)

        model.typed = name
        #expect(model.matches)
        let work = Task { await model.delete() }
        for _ in 0..<200 where !model.stepUp.isAsking { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(services.session.me != nil && model.isDeleting)
        await model.stepUp.begin()
        model.stepUp.secret = "424242"
        await model.stepUp.confirm()
        model.stepUp.closed()
        await work.value
        #expect(model.state == .deleted("m•••@example.com"))
        #expect(services.session.me == nil && security.renewals == 1)
        let asked = await server.asked
        #expect(asked.count == 2 && asked[1].contains(name) && asked[1].contains("apple-code"))
    }

    @Test("closing Apple's sheet or the confirmation deletes nothing")
    func cancels() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let security = FixtureAccountSecurity()
        security.methods.providers.append(.init(name: "Apple", email: "maya@example.com"))
        let model = DeleteAccountModel(services: services, security: security, farewell: .zero, askApple: { .cancelled })
        await model.load()
        model.typed = model.preview?.username ?? ""
        await model.delete()
        #expect(model.problem == StepUp.notDone && services.session.me != nil)
    }

    @Test("a store membership names the store and says that billing goes on")
    func stores() async throws {
        let services = try await AppServices.loadedFixtures("store-member-ios")
        let preview = try await services.api.value(.deletionPreview())
        let words = try #require(DeleteAccountModel.membership(preview.membership))
        #expect(words.title.contains("App Store") && words.text.contains("does not cancel") && words.store == .appStore)
        let android = try await AppServices.loadedFixtures("store-member-android").api.value(.deletionPreview())
        #expect(DeleteAccountModel.membership(android.membership)?.title.contains("Google Play") == true)
    }
}

@Suite("Linking Lichess")
struct LichessAuthorizationTests {
    @Test("PKCE: the page gets the hash of the verifier, never the verifier")
    func challenge() throws {
        let request = LichessAuthorization(clientID: "replay-chess-dev")
        let items = try #require(URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems)
        let values = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        let hash = Data(SHA256.hash(data: Data(request.verifier.utf8))).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        #expect(values["code_challenge"] == hash && values["code_challenge_method"] == "S256")
        #expect(values["redirect_uri"] == "tech.playchess.app:/lichess")
        #expect(!request.url.absoluteString.contains(request.verifier))
        #expect((43...128).contains(request.verifier.count))
        #expect(LichessAuthorization(clientID: "x").state != request.state)
    }

    @Test("an answer counts only with the state of this request")
    func answers() throws {
        let request = LichessAuthorization(clientID: "x", verifier: "v", state: "s1")
        #expect(try request.code(from: URL(string: "tech.playchess.app:/lichess?code=abc&state=s1")!) == "abc")
        #expect(throws: LichessSignIn.Failure.stale) { try request.code(from: URL(string: "tech.playchess.app:/lichess?code=abc&state=s2")!) }
        #expect(throws: LichessSignIn.Failure.denied) {
            try request.code(from: URL(string: "tech.playchess.app:/lichess?error=access_denied&state=s1")!)
        }
    }
}

@MainActor
@Suite("Connected accounts")
struct ConnectedTests {
    @Test("a pasted address is a username", arguments: [
        (" @Maya_K ", "Maya_K"), ("https://www.chess.com/member/maya", "maya"), ("chess.com/member/maya/", "maya"),
    ])
    func usernames(_ typed: String, _ name: String) { #expect(ConnectedModel.username(in: typed) == name) }

    @Test("the cards of a member with both accounts")
    func cards() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = ConnectedModel(services: services)
        await model.load()
        #expect(Set(model.accounts.map(\.provider)) == [.chesscom, .lichess])
        for account in model.accounts {
            let card = ConnectedCard(account, now: services.clock.now)
            #expect(!card.line.isEmpty && !card.username.isEmpty)
        }
    }

    @Test("times ago", arguments: [(30.0, "just now"), (120, "2 minutes ago")])
    func ago(_ seconds: Double, _ words: String) {
        let now = Date(timeIntervalSince1970: 1_000_000)
        #expect(ConnectedCard.ago(now.addingTimeInterval(-seconds), now: now) == words)
    }
}

@MainActor
@Suite("Training settings")
struct TrainingTests {
    @Test("only changed values are sent, and new positions stay below the cap")
    func changes() async throws {
        let model = TrainingModel(services: try await AppServices.loadedFixtures("member-default"), delay: .zero)
        await model.load()
        #expect(model.prefs.bankDailyCap == 10 && model.prefs.newPerDay == 5)
        model.change { $0.bankDailyCap = 4 }
        #expect(model.prefs.newPerDay == 3)
        var new = TrainingPlan()
        new.releaseHour = 9
        #expect(TrainingModel.patch(from: TrainingPlan(), to: new) == TrainPrefsPatch(releaseHour: 9))
    }

    @Test("more new positions than positions are refused with a word")
    func cap() async throws {
        let model = TrainingModel(services: try await AppServices.loadedFixtures("member-default"), delay: .zero)
        await model.load()
        model.change { $0.bankDailyCap = 5 }
        #expect(model.prefs.newPerDay == 5)
        model.change { $0.newPerDay = 10 }
        #expect(model.prefs.newPerDay == 5 && model.capProblem == "Use no more than 5.")
        model.change { $0.newPerDay = 3 }
        #expect(model.capProblem == nil && model.prefs.newPerDay == 3)
    }

    @Test("quick changes are sent one after another, and the last one stays")
    func quick() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = PlanServer(fixtures.api)
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let model = TrainingModel(services: services, delay: .zero)
        await model.load()
        for hour in [9, 10, 11] {
            model.change { $0.releaseHour = hour }
            try? await Task.sleep(for: .milliseconds(8))
        }
        for _ in 0..<400 {
            if await server.stored == 11, model.showsSaved { break }
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(await server.stored == 11 && model.prefs.releaseHour == 11)
        #expect(await server.mostAtOnce == 1)
    }

    /// Answers a change of the plan slowly, with what it stored.
    private actor PlanServer: APIClientProtocol {
        private let fixtures: any APIClientProtocol
        private(set) var stored = 8
        private(set) var mostAtOnce = 0
        private var now = 0

        init(_ fixtures: any APIClientProtocol) { self.fixtures = fixtures }

        func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
            guard request.method == .patch, let patch = request.body as? TrainPrefsPatch else { return try await fixtures.send(request) }
            now += 1
            mostAtOnce = max(mostAtOnce, now)
            try? await Task.sleep(for: .milliseconds(20))
            now -= 1
            stored = patch.releaseHour ?? stored
            let plan = try await fixtures.send(.trainPrefs())
            var answer = plan.value
            answer.releaseHour = stored
            guard let value = answer as? Value else { throw APIError(code: .internal) }
            return APIResponse(value: value)
        }

        func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { try await fixtures.data(request) }
        nonisolated func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> { fixtures.events(request) }
    }

    @Test("zones are found by city and by offset; two names of one clock are the same")
    func zones() {
        let zones = TimeZones.all()
        #expect(TimeZones.search("new york", in: zones).contains { $0.id == "America/New_York" })
        #expect(TimeZones.search("UTC+05:30", in: zones).contains { $0.city == "Kolkata" || $0.city == "Calcutta" })
        #expect(TimeZones.isSameClock("Asia/Calcutta", "Asia/Kolkata"))
        #expect(!TimeZones.isSameClock("Asia/Kolkata", "Europe/London"))
    }
}

@MainActor
@Suite("Words of the settings")
struct SettingsWordsTests {
    @Test("the list says what is set")
    func summaries() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        #expect(SettingsSummary.board(services.prefs.value.board).contains("coordinates"))
        #expect(SettingsSummary.masked(email: "rohit@gmail.com") == "r••••@gmail.com")
        #expect(SettingsSummary.masked(email: "nothing") == "••••")
        #expect(SettingsSummary.hour(8) == "08:00")
        #expect(SettingsSummary.membership(nil) == "No membership")
        let membership = SettingsSummary.membership(services.session.me?.entitlement)
        #expect(membership.hasPrefix("Coaching"))
        let lapsed = try await AppServices.loadedFixtures("lapsed")
        #expect(SettingsSummary.membership(lapsed.session.me?.entitlement) == "No membership")
    }

    @Test("a username is checked here before the server is asked")
    func usernames() {
        #expect(UsernameHint.clean(" @maya ") == "maya")
        #expect(UsernameHint.local("ma", current: nil) == .rule)
        #expect(UsernameHint.local("_maya", current: nil) == .invalid)
        #expect(UsernameHint.local("maya", current: "maya") == .current)
        #expect(UsernameHint.local("maya_k", current: "maya") == .checking)
    }

    @Test("a mail address", arguments: [("a@b.co", true), ("a@b", false), ("a b@c.com", false), ("", false)])
    func mails(_ text: String, _ isValid: Bool) { #expect(AccountText.looksLikeEmail(text) == isValid) }
}

@MainActor
@Suite("Help, contact and legal pages")
struct SupportTests {
    @Test("the search needs every word and puts questions first")
    func search() async throws {
        let help = try await AppServices.loadedFixtures("member-default").api.value(.help())
        let found = HelpSearch.find("delete account", in: help.answers)
        #expect(found.first?.q.localizedCaseInsensitiveContains("delete") == true)
        #expect(HelpSearch.find("xylophone", in: help.answers).isEmpty)
        #expect(HelpSearch.find("  ", in: help.answers).count == help.answers.count)
    }

    @Test("every link of an answer to another part of Help finds its topic, and so does Why? of Connected accounts")
    func parts() async throws {
        let help = try await AppServices.loadedFixtures("member-default").api.value(.help())
        #expect(HelpSearch.place(of: "coach-review", in: help).map { "\($0.topic) \($0.answer ?? "-")" } == "coach-review -")
        #expect(HelpSearch.place(of: "fair-use", in: help).map { "\($0.topic) \($0.answer ?? "-")" } == "coach-review fair-use")
        #expect(HelpSearch.place(of: "nothing", in: help) == nil)
        let links = help.answers.flatMap(\.links).map(\.href) + help.popular.flatMap { [$0.href, $0.signedInHref ?? ""] } + ["/help#what-we-import"]
        for link in links where link.hasPrefix("/help#") { #expect(HelpSearch.place(of: String(link.dropFirst(6)), in: help) != nil, "\(link)") }
    }

    @Test("a message about a bug names the app and the device, unless the person says no")
    func contact() throws {
        var form = ContactForm(name: " Maya ", email: "maya@example.com", topic: .bug, message: "The board is upside down")
        #expect(form.isComplete)
        #expect(form.message(about: "ReplayChess 1.0").message == "The board is upside down\n\nReplayChess 1.0")
        #expect(form.message(about: "x").name == "Maya")
        form.addsDevice = false
        #expect(form.message(about: "ReplayChess 1.0").message == "The board is upside down")
        form.topic = .billing
        form.addsDevice = true
        #expect(form.message(about: "ReplayChess 1.0").message == "The board is upside down")
        form.message = String(repeating: "x", count: 6000)
        form.topic = .bug
        #expect(form.message(about: "ReplayChess 1.0").message.count == 5000)
        form.message = "short"
        #expect(!form.isComplete)
    }

    @Test("a path in a legal text opens in the app, an address outside")
    func links() throws {
        let runs = try JSONDecoder().decode(
            [LegalDocument.Run].self, from: Data(#"[{"text":"See "},{"text":"privacy","href":"/privacy"},{"text":"mail","href":"mailto:a@b.co"}]"#.utf8))
        let text = LegalRuns.text(runs)
        #expect(String(text.characters) == "See privacymail")
        let links = text.runs.compactMap(\.link)
        #expect(links.map(\.absoluteString) == ["rcpath:/privacy", "mailto:a@b.co"])
        #expect(links.first?.path() == "/privacy")
        #expect(LegalDate.words("2026-12-01") == "1 December 2026")
    }

    @Test("everything that the build contains has its licence, in the version that is built in")
    func licences() throws {
        let ours = LicenceTexts.all.map(\.name).joined(separator: "\n")
        let project = try RepoFiles.text("apps/ios/project.yml")
        for match in project.matches(of: #/  (\w+):\n    url: \S+\n    exactVersion: (\S+)/#) {
            #expect(ours.contains("\(match.1) \(match.2)"), "\(match.1) \(match.2)")
        }
        let package = try RepoFiles.text("apps/ios/Packages/ReplayKit/Package.swift")
        for match in package.matches(of: #/url: "\S+\/([\w-]+)", exact: "(\S+)"/#) where match.1 != "swift-snapshot-testing" {
            let name = match.1.replacing("-ios", with: "").capitalized
            #expect(ours.contains("\(name) \(match.2)"), "\(name) \(match.2)")
        }
        #expect(LicenceTexts.all.allSatisfy { $0.text.count > 300 })
        #expect(LicenceTexts.all.first { $0.id == "chal" }?.text.contains("Naman Thanki") == true)
        #expect(LicenceTexts.all.filter { $0.licence.contains("Open Font") }.allSatisfy { $0.text.contains("SIL OPEN FONT LICENSE") })
    }

    @Test("the numbers of the grading page are the grader's")
    func grading() throws {
        let win = try RepoFiles.text("packages/chess-analysis/src/winpct.ts")
        #expect(win.contains("WIN_K = 0.00368208") && GradingText.winFormula.contains("0.00368208"))
        #expect(win.contains("WIN_CP_CLAMP = 1000") && GradingText.winNote.contains("±1,000"))
        #expect(GradingText.labels.count == 11)
    }
}
