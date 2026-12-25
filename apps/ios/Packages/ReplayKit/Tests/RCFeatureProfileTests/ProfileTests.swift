import CoreGraphics
import Foundation
import ImageIO
import RCData
import RCTestSupport
import Testing
import UniformTypeIdentifiers

@testable import RCFeatureProfile

@MainActor
@Suite("A profile's words")
struct ProfileTextTests {
    private func player() async throws -> PlayerProfile.Player {
        let services = try await AppServices.loadedFixtures("member-default")
        return try await services.api.value(.myProfileOverview()).player
    }

    @Test("the line under the name")
    func meta() async throws {
        var player = try await player()
        #expect(ProfileText.meta(player, isOwn: true) == "Rapid 1195 · 52 games incl. imported · Chess.com")
        #expect(ProfileText.meta(player, isOwn: false) == "Rapid 1195 · 52 games · Chess.com")
        player.ratings["rapid"]?.provisional = true
        player.gamesTotal = 1
        player.gamesImported = 0
        player.linked = []
        #expect(ProfileText.meta(player, isOwn: true) == "Rapid 1195? · 1 game")
        player.headline = nil
        player.gamesTotal = nil
        #expect(ProfileText.meta(player, isOwn: true).isEmpty)
        #expect(ProfileText.joined(player.joinedAt) == "Joined Nov 2026")
    }

    @Test("signs are typographic", arguments: [(38, "+38"), (-12, "−12"), (0, "±0")])
    func signed(_ n: Int, _ text: String) { #expect(ProfileText.signed(n) == text) }

    @Test("a sentence that the server cut ends after a whole word")
    func sentences() {
        #expect(ProfileText.sentence("missed forks in the opening") == "Missed forks in the opening")
        let cut = "Blunders per 100 moves, by time left on your clock. Below 2 minutes the rate dr…"
        #expect(cut.count == 80)
        #expect(ProfileText.sentence(cut) == "Blunders per 100 moves, by time left on your clock. Below 2 minutes the rate…")
    }

    @Test("a missing name is looked up by its first letters", arguments: [("martin_kk", "mart"), ("@bo", "bo"), ("x", "x")])
    func suggestion(_ missing: String, _ query: String) { #expect(ProfileText.suggestion(for: missing) == query) }

    @Test("points at the same instant are one point, the later one")
    func chart() throws {
        let history = try JSONDecoder().decode(
            RatingHistory.self, from: Data(#"{"pool":"rapid","points":[[100,1200],[100,1212],[200,1220]],"aria":"a"}"#.utf8))
        #expect(history.chart.map(\.rating) == [1212, 1220])
        #expect(history.chart.first?.date == Date(timeIntervalSince1970: 100))
    }

    @Test("every kind of milestone that the server makes has a picture")
    func milestones() throws {
        let kinds = try RepoFiles.strings(ofConstant: "MILESTONE_KINDS", in: "packages/domain/src/milestones/definitions.ts")
        for kind in kinds {
            var item = try JSONDecoder().decode(MilestoneItem.self, from: Data(#"{"kind":"","key":"","title":"t","progress":1,"target":1}"#.utf8))
            item.kind = kind
            #expect(item.art != nil, "\(kind)")
        }
    }

    @Test("the pool of a classical player joins the usual three")
    func pools() {
        #expect(TimeClass.shown(with: .rapid) == [.bullet, .blitz, .rapid])
        #expect(TimeClass.shown(with: .classical) == [.bullet, .blitz, .rapid, .classical])
        #expect(TimeClass.shown(with: .untimed) == [.bullet, .blitz, .rapid])
    }
}

/// The fixtures, with every other player private: the server then sends the name and the rating only.
actor PrivatePlayers: APIClientProtocol {
    private let fixtures: any APIClientProtocol
    private(set) var asked: [String] = []

    init(_ fixtures: any APIClientProtocol) { self.fixtures = fixtures }

    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        asked.append(request.path)
        var answer = try await fixtures.send(request)
        guard var profile = answer.value as? PlayerProfile else { return answer }
        profile.access = .limited
        profile.overview = nil
        profile.player.bio = nil
        if let limited = profile as? Value { answer.value = limited }
        return answer
    }

    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { try await fixtures.data(request) }
    nonisolated func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> { fixtures.events(request) }
}

/// The fixtures, where the test takes some paths away and holds others back.
actor FlakyServer: APIClientProtocol {
    private let fixtures: any APIClientProtocol
    private(set) var asked: [String] = []
    private var broken: Set<String> = []
    private var held: Set<String> = []

    init(_ fixtures: any APIClientProtocol) { self.fixtures = fixtures }

    func breaks(_ paths: String...) { broken = Set(paths) }
    func holds(_ paths: String...) { held = Set(paths) }
    func forget() { asked = [] }

    func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        asked.append(request.path)
        for _ in 0..<400 where held.contains(request.path) { try? await Task.sleep(for: .milliseconds(5)) }
        if broken.contains(request.path) { throw APIError(code: .offline) }
        return try await fixtures.send(request)
    }

    func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { try await fixtures.data(request) }
    nonisolated func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> { fixtures.events(request) }
}

/// A socket that says what the test tells it.
@MainActor @Observable
final class ScriptedSocket: RealtimeProtocol {
    let status = RealtimeStatus.live
    @ObservationIgnored private var readers: [(names: Set<String>, AsyncStream<RealtimeEvent>.Continuation)] = []
    var isHeard: Bool { !readers.isEmpty }

    func say(_ name: String, _ payload: JSONValue = .object([:])) {
        for (names, reader) in readers where names.contains(name) { reader.yield(RealtimeEvent(name: name, payload: payload)) }
    }

    func hold(_ kind: RealtimeHoldKind) -> RealtimeHold { RealtimeHold(kind: kind) {} }
    func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent> {
        let (stream, reader) = AsyncStream<RealtimeEvent>.makeStream()
        readers.append((names, reader))
        return stream
    }
    func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue { .null }
    func send(_ name: String, _ payload: JSONValue) {}
    func reconnect() {}
}

@MainActor
@Suite("A profile that changes while it is open")
struct ProfileRefreshTests {
    private func open(_ who: ProfileModel.Who, socket: ScriptedSocket? = nil) async throws -> (ProfileModel, FlakyServer, AppServices) {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = FlakyServer(fixtures.api)
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs, realtime: socket)
        let model = ProfileModel(who: who, services: services)
        await model.load()
        return (model, server, services)
    }

    private func until(_ done: @MainActor () async -> Bool) async {
        for _ in 0..<400 { if await done() { return } else { try? await Task.sleep(for: .milliseconds(5)) } }
    }

    @Test("pulling down loads every opened part again and never leaves one empty")
    func pull() async throws {
        let (model, server, _) = try await open(.me)
        model.pool = .blitz
        await model.loadRating(.blitz)
        await model.loadStats(.blitz)
        await model.loadStats(.rapid)
        await model.loadMilestones()
        await server.forget()
        #expect(await model.load(reload: true))
        #expect(model.ratings[.blitz]?.value != nil && model.stats[.blitz]?.value != nil && model.milestones.value != nil)
        // The other pool loads when it is chosen.
        #expect(model.stats[.rapid] == nil)
        #expect(await server.asked.sorted() == ["/api/me/milestones", "/api/me/profile/overview", "/api/me/rating-history", "/api/me/stats"])

        await server.breaks("/api/me/stats", "/api/me/milestones")
        #expect(await model.load(reload: true))
        #expect(model.stats[.blitz]?.value != nil && model.milestones.value != nil)

        await server.breaks("/api/me/profile/overview")
        #expect(await model.load(reload: true) == false)
        #expect(model.profile != nil)
    }

    @Test("a page is not shown before it is known whether it is for this person")
    func waits() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = FlakyServer(fixtures.api)
        await server.holds("/api/players/tal_fan_77/me")
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let model = ProfileModel(who: .username("tal_fan_77"), services: services)
        let loading = Task { _ = await model.load() }
        await until { await server.asked.count == 2 }
        try? await Task.sleep(for: .milliseconds(50))
        #expect(model.profile == nil && model.relation == nil)
        await server.holds()
        await loading.value
        #expect(model.profile != nil && model.canChallenge)
    }

    @Test("a profile whose viewer part does not load still shows, without a challenge")
    func withoutViewer() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = FlakyServer(fixtures.api)
        await server.breaks("/api/players/tal_fan_77/me")
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let model = ProfileModel(who: .username("tal_fan_77"), services: services)
        await model.load()
        #expect(model.profile != nil && !model.canChallenge && model.relation == nil)
    }

    @Test("reviews that end one after another load the own page once")
    func follows() async throws {
        let socket = ScriptedSocket()
        let (model, server, _) = try await open(.me, socket: socket)
        var changes = 0
        let following = Task { await model.follow(pause: .milliseconds(30)) { changes += 1 } }
        await until { socket.isHeard }
        await server.forget()
        for _ in 0..<5 { socket.say("analysis:done") }
        await until { changes > 0 }
        try? await Task.sleep(for: .milliseconds(80))
        #expect(changes == 1)
        #expect(await server.asked == ["/api/me/profile/overview"])
        following.cancel()
    }

    @Test("a block from the report sheet reaches the page behind it")
    func blockedElsewhere() async throws {
        let socket = ScriptedSocket()
        let (model, server, _) = try await open(.username("tal_fan_77"), socket: socket)
        let following = Task { await model.follow {} }
        await until { socket.isHeard }
        await server.forget()
        socket.say("blocks:changed", ["username": "somebody_else", "blocked": true])
        socket.say("blocks:changed", ["username": "Tal_Fan_77", "blocked": true])
        await until { await !server.asked.isEmpty }
        try? await Task.sleep(for: .milliseconds(30))
        #expect(await server.asked == ["/api/players/tal_fan_77/me"])
        following.cancel()
    }

    @Test("games: a refresh that fails keeps them, another filter that fails says so, and both can be tried again")
    func games() async throws {
        let (_, server, services) = try await open(.me)
        let games = PlayerGames(username: "knightowl_88", isOwn: true, services: services)
        await games.loadFirst()
        let count = try #require(games.rows?.count)
        await server.breaks("/api/me/games", "/api/games")
        #expect(await games.reload() == false)
        #expect(games.rows?.count == count && !games.failed && !games.isLoading)
        games.outcome = .win
        #expect(games.isSwitching)
        await until { games.failed }
        #expect(games.rows == nil && games.failed && !games.isLoading)
        await server.breaks()
        #expect(await games.reload())
        #expect(games.shown == .win && games.rows?.allSatisfy { $0.result == .win } == true && !games.isSwitching)
    }
}

@MainActor
@Suite("A profile's page")
struct ProfileModelTests {
    @Test("the own page: the profile, then each part once it is opened")
    func own() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = ProfileModel(who: .me, services: services)
        await model.load()
        #expect(model.profile?.player.username == "knightowl_88")
        #expect(model.isOwn && model.isSelf && !model.isLimited && !model.canChallenge && model.relation == nil)
        #expect(model.currentPool == .rapid)
        await model.loadRating(.blitz)
        #expect(model.ratings[.blitz]?.value != nil)
        await model.loadStats(.rapid)
        #expect(model.stats[.rapid]?.value?.games == 17)
        await model.loadMilestones()
        #expect(model.milestones.value?.achieved.count == 5)
    }

    @Test("another member can be challenged; blocking hides that at once, unblocking brings it back")
    func block() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = ProfileModel(who: .username("tal_fan_77"), services: services)
        await model.load()
        #expect(model.canChallenge && !model.isSelf)
        #expect(await model.setBlocked(true))
        #expect(model.isBlocked && !model.canChallenge && model.online == nil)
        #expect(await model.setBlocked(false))
        #expect(!model.isBlocked)
    }

    @Test("a private player shows a name and a rating, and nothing else is asked for")
    func privatePlayer() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = PrivatePlayers(fixtures.api)
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let model = ProfileModel(who: .username("tal_fan_77"), services: services)
        await model.load()
        #expect(model.isLimited && model.online == nil && !model.isSelf)
        #expect(model.profile?.player.headline?.rating != nil)
        let asked = await server.asked
        // Both at the same time, so in any order.
        #expect(asked.sorted() == ["/api/players/tal_fan_77", "/api/players/tal_fan_77/me"])
    }

    @Test("their own public page is not somebody else's")
    func asOthers() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = ProfileModel(who: .username("knightowl_88"), services: services)
        await model.load()
        #expect(model.isSelf && !model.isOwn && !model.canChallenge)
    }

    @Test("no connection and no copy: failed; an unknown name: missing")
    func failures() async throws {
        let offline = ProfileModel(who: .username("tal_fan_77"), services: try await AppServices.loadedFixtures("errors-500"))
        await offline.load()
        guard case .failed = offline.state else { Issue.record("\(offline.state)"); return }
        let missing = ProfileModel(who: .username("nobody_here"), services: try await AppServices.loadedFixtures("errors-404"))
        await missing.load()
        guard case .missing = missing.state else { Issue.record("\(missing.state)"); return }
    }

    @Test("the games of a member come from the archive, with the total")
    func games() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let games = PlayerGames(username: "knightowl_88", isOwn: true, services: services)
        await games.loadFirst()
        #expect(games.rows?.isEmpty == false)
        #expect(games.total == 52)
        games.outcome = .win
        for _ in 0..<400 where games.isLoading || games.rows?.contains(where: { $0.result != .win }) != false {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(games.rows?.allSatisfy { $0.result == .win } == true)
    }
}

@Suite("Editing a profile")
struct EditProfileTests {
    private func saved(_ change: (inout MyProfile) -> Void = { _ in }) throws -> MyProfile {
        var profile = try JSONDecoder().decode(
            MyProfile.self,
            from: Data(#"{"username":"maya","displayName":"Maya","initials":"MA","bio":"Quiet moves","countryCode":"IN","visibility":"public","avatarUrl":"https://a/b"}"#.utf8))
        change(&profile)
        return profile
    }

    @Test("names", arguments: [
        ("  Maya   K. ", nil), ("Zoë-Ana 2", nil), ("ab", "Use at least 3 characters."),
        ("abcdefghijklmnopqrstuvwxy", "Use 24 characters or fewer."), ("knight_owl", "Letters, numbers, spaces, dots and dashes only."),
    ] as [(String, String?)])
    func names(_ name: String, _ problem: String?) { #expect(ProfileRules.nameProblem(name) == problem) }

    @Test("bios", arguments: [
        ("I like quiet positions.\nAnd loud endgames", nil), ("see www.me", "No links in your bio."), ("mail a@b.com", "No links in your bio."),
        ("my site is Chess.com", "No links in your bio."), ("e4.e5 is fine", nil), (String(repeating: "a", count: 161), "Keep it to 160 characters."),
    ] as [(String, String?)])
    func bios(_ bio: String, _ problem: String?) { #expect(ProfileRules.bioProblem(bio) == problem) }

    @Test("only what changed is sent")
    func patch() throws {
        let saved = try saved()
        var draft = ProfileDraft(saved)
        #expect(draft.patch(against: saved) == nil)
        draft.name = " Maya "
        #expect(draft.patch(against: saved) == nil)
        draft.bio = ""
        draft.country = nil
        #expect(draft.patch(against: saved) == ProfilePatch(bio: .some(nil), countryCode: .some(nil)))
        draft = ProfileDraft(saved)
        draft.picture = .initials
        draft.visibility = .private
        #expect(draft.patch(against: saved) == ProfilePatch(visibility: .private, avatar: .initials))
    }

    @Test("an old name that breaks the rule does not stop the rest")
    func oldName() throws {
        let saved = try saved { $0.displayName = "knight_owl" }
        var draft = ProfileDraft(saved)
        draft.bio = "New"
        #expect(draft.problems(against: saved).name == nil)
        draft.name = "knight_owl2"
        #expect(draft.problems(against: saved).name != nil)
    }

    @MainActor
    @Test("saving stores the draft and says so")
    func save() async throws {
        let model = EditProfileModel(services: try await AppServices.loadedFixtures("member-default"))
        await model.load()
        #expect(model.status == "No changes yet." && !model.canSave)
        model.draft?.name = "x"
        #expect(model.status == "Fix the highlighted fields to save." && !model.canSave)
        model.draft?.name = "Knight Owl"
        #expect(model.status == "You have unsaved changes." && model.canSave)
        #expect(await model.save())
        #expect(model.status == "All changes saved.")
    }

    @Test("what was typed moves on top of what the server has now")
    func moves() throws {
        let old = try saved()
        let new = try saved {
            $0.username = "maya_k"
            $0.visibility = .private
            $0.bio = "Changed elsewhere"
        }
        var draft = ProfileDraft(old)
        draft.name = "Maya K"
        draft.picture = .upload(key: "k")
        let moved = draft.moved(from: old, to: new)
        #expect(moved.name == "Maya K" && moved.bio == "Changed elsewhere" && moved.visibility == .private)
        #expect(moved.patch(against: new) == ProfilePatch(displayName: "Maya K", avatar: .upload(key: "k")))
    }

    @MainActor
    @Test("a name chosen in Account settings is there when the page comes back, and the typed text stays")
    func comesBack() async throws {
        let fixtures = try await AppServices.loadedFixtures("member-default")
        let server = FlakyServer(fixtures.api)
        let services = AppServices(config: fixtures.config, api: server, session: fixtures.session, prefs: fixtures.prefs)
        let model = EditProfileModel(services: services)
        await model.load()
        model.draft?.name = "Knight Owl"
        await model.load()
        #expect(await server.asked == ["/api/me/profile", "/api/me/profile"])
        #expect(model.draft?.name == "Knight Owl" && model.hasUnsaved)
        await server.breaks("/api/me/profile")
        await model.load()
        #expect(model.saved != nil && model.draft?.name == "Knight Owl")
    }

    @MainActor
    @Test("a server that fails loses nothing")
    func saveFails() async throws {
        let model = EditProfileModel(services: try await AppServices.loadedFixtures("errors"))
        await model.load()
        guard model.saved != nil else { return }
        model.draft?.name = "Knight Owl"
        #expect(await model.save() == false)
        #expect(model.draft?.name == "Knight Owl")
    }

    @Test("every country has a name and appears once")
    func countries() throws {
        let web = try RepoFiles.text("apps/web/features/profile-edit/form.ts")
        let codes = web.matches(of: /\b[A-Z]{2}\b/).map { String($0.0) }.filter { !["ME", "CT", "AP", "PA"].contains($0) || $0 == "ME" || $0 == "PA" }
        let ours = Set(Countries.all.map(\.id))
        #expect(ours.count == Countries.all.count)
        #expect(Set(codes).subtracting(ours).subtracting(["CT", "AP"]).isEmpty)
        #expect(ours.subtracting(codes).isEmpty)
        #expect(Countries.search("kingdom").map(\.id) == ["GB"])
        #expect(Countries.name("IN") == "India")
    }
}

@Suite("Cropping a photo")
struct SquareCropTests {
    @Test("the short side fills the square, from the middle")
    func start() {
        let crop = SquareCrop(size: CGSize(width: 400, height: 200), box: 100)
        #expect(crop.shown == CGSize(width: 200, height: 100))
        #expect(crop.rect == CGRect(x: 100, y: 0, width: 200, height: 200))
    }

    @Test("the square never leaves the picture")
    func edges() {
        var crop = SquareCrop(size: CGSize(width: 400, height: 200), box: 100)
        crop.move(to: CGSize(width: 999, height: 999))
        #expect(crop.rect == CGRect(x: 0, y: 0, width: 200, height: 200))
        crop.setZoom(2)
        crop.move(to: CGSize(width: -999, height: -999))
        #expect(crop.rect == CGRect(x: 300, y: 100, width: 100, height: 100))
        crop.setZoom(0.2)
        #expect(crop.zoom == 1 && crop.rect == CGRect(x: 200, y: 0, width: 200, height: 200))
    }

    @Test("the picture that is sent is a 256 pixel JPEG without the place where it was taken")
    func jpeg() throws {
        let context = try #require(CGContext(
            data: nil, width: 600, height: 300, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        let original = NSMutableData()
        let target = try #require(CGImageDestinationCreateWithData(original, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(
            target, try #require(context.makeImage()),
            [kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 51.5, kCGImagePropertyGPSLatitudeRef: "N"]] as CFDictionary)
        #expect(CGImageDestinationFinalize(target))

        let photo = try #require(AvatarImage.decode(original as Data))
        let data = try #require(AvatarImage.jpeg(photo, SquareCrop(size: CGSize(width: photo.width, height: photo.height), box: 300).rect))
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        let facts = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        #expect(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
        #expect(facts[kCGImagePropertyPixelWidth] as? Int == 256 && facts[kCGImagePropertyPixelHeight] as? Int == 256)
        #expect(facts[kCGImagePropertyGPSDictionary] == nil)
        #expect(data.count < 2_097_152)
        #expect(AvatarImage.decode(Data("not a picture".utf8)) == nil)
    }
}

@Suite("Reports")
struct ReportFormTests {
    private func json(_ form: ReportForm) throws -> [String: String] {
        try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(form.report))
    }

    @Test("a player, and a player in one game")
    func player() throws {
        var form = ReportForm(target: .player(ref: "p1", name: "Sven", username: "sven"))
        form.note = "  Moves at once  "
        #expect(try json(form) == ["targetType": "user", "targetRef": "p1", "reason": "cheating", "note": "Moves at once"])
        form.game = "g1"
        #expect(try json(form) == [
            "targetType": "game", "targetRef": "g1", "reportedUserRef": "p1", "reason": "cheating", "note": "Moves at once",
        ])
        form.reason = "inappropriate_name"
        #expect(!form.takesGame)
        #expect(try json(form)["targetType"] == "user")
        #expect(form.player?.username == "sven")
    }

    @Test("a tournament goes to its host, by name")
    func tournament() throws {
        var form = ReportForm(target: .tournament(name: "Bad Name", hostRef: "h1", hostName: "Sven"))
        #expect(try json(form) == ["targetType": "user", "targetRef": "h1", "reason": "inappropriate_name", "note": "Tournament “Bad Name”"])
        form.note = String(repeating: "x", count: 600)
        #expect(try json(form)["note"]?.count == 500)
    }

    @Test("every reason of every sheet is one that the server knows")
    func reasons() throws {
        let targets: [ReportTarget] = [
            .player(ref: "p", name: "n"), .game(ref: "g", playerRef: "p", name: "n"), .tournament(name: "t", hostRef: "h", hostName: "n"),
            .coachAnswer(ref: "c"), .sharedPosition(code: "s"), .mistake(ref: "m", fen: "f"), .puzzle(id: "z", fen: "f"),
        ]
        for target in targets {
            var form = ReportForm(target: target)
            #expect(form.reasons.count >= 3)
            for reason in form.reasons {
                form.reason = reason.id
                #expect(try json(form)["reason"] == reason.id)
            }
        }
    }

    @Test("too many reports say when to come back")
    func limits() {
        #expect(ReportForm.problem(APIError(code: .rateLimited, retryAfter: .seconds(61))) == "Too many reports. Try again in 2 min.")
        #expect(ReportForm.problem(APIError(code: .offline)) == "Couldn't send the report. Try again.")
    }
}
