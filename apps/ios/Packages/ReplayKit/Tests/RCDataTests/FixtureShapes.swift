import Foundation
import RCTestSupport

@testable import RCData

/// One endpoint of the app: the request its factory makes, and how its answer is read.
struct Shape: Sendable {
    let name: String
    let method: String
    let path: String
    let query: [(name: String, value: String)]
    let body: (any Encodable & Sendable)?
    /// The answer depends on this parameter: the model reads only answers recorded with it.
    var needs: String?
    /// Reads `data` strictly and writes it again.
    let roundTrip: @Sendable (JSONValue) throws -> JSONValue
}

func shape<Value: Codable & Sendable>(_ request: APIRequest<Value>) -> Shape {
    Shape(
        name: "\(Value.self)", method: request.method.rawValue, path: request.path, query: request.query, body: request.body,
        roundTrip: { try JSONValue(encoding: $0.decode(Value.self)) })
}

func shape<Value: Codable & Sendable>(_ request: APIRequest<Value>, needs parameter: String) -> Shape {
    var shape = shape(request)
    shape.needs = parameter
    return shape
}

/// Answers that are not JSON.
func file(_ request: APIRequest<Data>) -> Shape {
    Shape(name: "Data", method: request.method.rawValue, path: request.path, query: request.query, body: nil, roundTrip: { $0 })
}

enum Shapes {
    static let ref = "cabcdefghijklmnopqrstuvwx"
    static let slug = "some-slug"
    static let code = "ZZZZZZZZ"
    static let user = "some_player"
    static let at = Date(timeIntervalSince1970: 1_798_137_000)
    static let id = UUID(uuidString: "6F9619FF-8B86-4D01-B42D-00CF4FC964FF")!
    static let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    static let tc = ClockSeconds(initialSeconds: 300, incrementSeconds: 3)

    /// `GameSnapshot` holds a type of RCRealtime; here any JSON stands for it.
    static let games: [Shape] = [
        shape(.createGame(NewGame(start: .initial, botElo: 1200, tc: tc)) as APIRequest<CreatedGame<JSONValue>>),
        shape(.game(ref) as APIRequest<GameDetail<JSONValue>>),
        shape(
            .completeGame(
                ref,
                GameCompletion(
                    rev: 3, moves: ["e2e4"], clocksMs: [300_000], result: .white, method: .resignation, assists: GameAssists(), endedAtClient: 1))),
        shape(.checkpoint(ref, GameCheckpoint(rev: 2, moves: ["e2e4"], clocksMs: [300_000], assists: GameAssists(hints: 1, undos: 0)))),
        shape(.myGames(GamesFilter(), cursor: nil)),
        shape(.reviewGames([ref])),
        file(.gamePGN(ref)), file(.exportPGN([ref])),
    ]

    /// An answer to each item of the recorded session.
    static let attempts: [JSONValue] = {
        let session = Recorded.all.first { $0.name == "POST /api/train/sessions" && $0.status < 300 }
        let items = (try? session?.body["data"]?.decode(TrainSession.self))?.items ?? []
        return items.compactMap { item in
            try? JSONValue(
                encoding: TrainAttempt(
                    clientAttemptId: id, sessionRef: ref, item: item, solved: true, firstTry: false, hintsUsed: 1, wrongMoves: ["e2e4"],
                    solutionShown: false, timeMs: 4_200, grade: .hard, suggestedGrade: .hard, reviewedAt: at))
        }
    }()

    static let account: [Shape] = [
        shape(.me()), shape(.preferences()), shape(.patchPreferences(["board": ["theme": "walnut"]], baseVersion: 3)),
        shape(.updateOnboarding(OnboardingPatch(step: .goals, ratingBand: .some(.r800to1200), goals: [.studyLegends], dailyMinutes: 10))),
        shape(.accounts()), shape(.lookUpChessCom("knightowl_88")), shape(.accountPreview(.chesscom, username: "knightowl_88")),
        shape(.linkChessCom("knightowl_88", context: .settings)),
        shape(
            .linkLichess(
                LichessExchange(
                    code: "abc", codeVerifier: String(repeating: "a", count: 43), redirectUri: "tech.playchess.app:/lichess", context: .onboarding))),
        shape(.syncAccount(.lichess)), shape(.retryImport(ref)), shape(.setAutoImport(.chesscom, false)),
        shape(.unlinkAccount(.chesscom, deleteGames: true)), shape(.importStatus()),
        shape(.myProfile()), shape(.updateProfile(ProfilePatch(displayName: "Owl", bio: .some(nil), countryCode: .some("IN"), visibility: .private, avatar: .initials))),
        shape(.avatarUpload(.webp, bytes: 40_000)), shape(.usernameAvailability("knightowl")), shape(.changeUsername("knightowl_89")),
        shape(.blockedPlayers()), shape(.block(user)), shape(.unblock(user)),
        shape(.pushDevices()),
        shape(
            .registerPushDevice(
                PushDeviceRegistration(
                    token: String(repeating: "ab", count: 32), environment: .sandbox, appId: "tech.playchess.app",
                    deviceId: id.uuidString.lowercased(), appVersion: "1.2.0"))),
        shape(.removePushDevice(deviceId: id.uuidString.lowercased())), shape(.removePushSubscription(ref)), shape(.testPush(ref)),
        shape(.pushClicked(id: ref, sig: String(repeating: "a", count: 22))),
        shape(.dataExport()), shape(.requestDataExport()), file(.downloadDataExport()),
        shape(.deletionPreview()), shape(.deleteAccount(confirm: "knightowl_88", appleAuthorizationCode: "c0de")),
    ]

    static let play: [Shape] = [
        shape(.playHub()), shape(.legendResume(slug)),
        shape(.createChallenge(NewChallenge(start: .legend(slug: "opera-game"), tc: .m5i3, color: .random, rated: false))),
        shape(.challenge(code)), shape(.acceptChallenge(code)), shape(.declineChallenge(code)), shape(.cancelChallenge(code)),
        shape(.sharePosition(NewSharedPosition(.game(ref: ref, ply: 12), note: "Look"))), shape(.sharedPosition(code)),
        shape(.deleteSharedPosition(code)),
        shape(.tournaments(.live)), shape(.tournament(slug, code: "ABCDEFGH")), shape(.participants(slug, search: "vera")),
        shape(.joinTournament(slug, inviteCode: "ABCDEFGH")), shape(.leaveTournament(slug)), shape(.standings(slug, minVersion: 4)),
        shape(.myTournament(slug)), shape(.startTournament(slug)), shape(.endTournament(slug)), shape(.tournamentResults(slug)),
        shape(.myTournamentResults(slug)), shape(.tournamentInvite(code, inviter: ref)), shape(.myTournaments()),
        shape(.player(user)), shape(.player(ref: ref)), shape(.myProfileOverview()), shape(.playerRelation(user)),
        shape(.ratingHistory(of: user, pool: .blitz)), shape(.myRatingHistory()), shape(.stats(of: user)), shape(.myStats(pool: .rapid)),
        shape(.milestones(of: user)), shape(.myMilestones()), shape(.games(of: user, PlayerGamesFilter(result: .win, sources: [.replay]))),
        shape(.searchPlayers("vera", signedIn: true)), shape(.searchPlayers("vera", signedIn: false)),
    ]

    static let train: [Shape] = [
        shape(.home()), shape(.badges()), shape(.trainToday()), shape(.bank()), shape(.bankNext(BankLink(), cursor: "abc"), needs: "cursor"), shape(.themes()),
        shape(.createSession(.daily())), shape(.session(ref)), shape(.sessionSummary(ref), needs: "include"), shape(.endSession(ref, .done)),
        shape(.extendSession(ref, after: "bank:1")), shape(.sendAttempts(attempts)), shape(.skipCard("m_abc", session: ref)), shape(.removeCard("m_abc")),
        shape(.trainPrefs()), shape(.updateTrainPrefs(TrainPrefsPatch(newPerDay: 5))), shape(.weakness()), shape(.recomputeWeakness()),
        shape(.weaknessSeen(version: 2)),
    ]

    static let review: [Shape] = [
        shape(.review(ref)), shape(.reviewStatus(ref)), shape(.analyse(ref)), shape(.retryAnalysis(ref)),
        shape(.saveReviewProgress(ref, ReviewProgressUpdate(momentIndex: 1, events: [ReviewProgressEvent(.viewed, ply: 12, at: at)]))),
        shape(.setMomentInBank(ref, ply: 12, true)), shape(.completeReview(ref)), shape(.reviewCompletePage(ref)), file(.reviewPGN(ref)),
        shape(.legendCompare(ref, explanation: true)), shape(.computeLegendCompare(ref)), shape(.practice(.game(ref: ref, ply: 12))),
        shape(.shareReview(ref)), shape(.updateReviewShare(code, showUsername: false)), shape(.revokeReviewShare(code)),
        shape(.sharedReview(code)),
        shape(.coachContext(game: ref, ply: 36, explain: true)), shape(.generalCoachContext()), shape(.olderCoachMessages(thread: ref, before: "abc")),
        shape(.coachMessage(ref)), shape(.coachSuggestions()), shape(.coachHint(fen: fen, level: 1, best: "e2e4", pv: ["e2e4", "e7e5"])),
        shape(.rateCoachMessage(ref, up: false, reason: .wrongMove, note: "No")), shape(.stopCoach(ref)),
    ]

    static let learn: [Shape] = [
        shape(.legends()), shape(.legend(slug)), shape(.lessons()), shape(.positions(.featured)), shape(.position(slug)), shape(.openings()),
        shape(.openingIndex(family: "C")), shape(.opening(slug)), shape(.lessonProgress()), shape(.lessonProgress(legend: slug)), shape(.lesson(slug)),
        shape(.saveLesson(slug, LessonProgressUpdate(runId: id, events: [.start(seq: 1, resume: false, contentVersion: 1)]))),
        shape(.saveDrill(slug, DrillResult(clientAttemptId: id, mistakes: 1, hintsUsed: 0, timeMs: 30_000, reviewedAt: at))),
    ]

    static let support: [Shape] = [
        shape(.search("opera", types: [.legend], signedIn: true)), shape(.search("opera", signedIn: false)),
        shape(.report(.coachAnswer(ref: ref, .wrong, note: "The move is not legal"))),
        shape(.contact(ContactMessage(name: "Owl", email: "owl@example.com", topic: .bug, message: "It does not work at all.", context: .init(path: "/home")))),
        shape(.feedback("It stopped", path: "/home")), shape(.help()), shape(.legal(.terms)), shape(.consent()),
        shape(.setConsent(ConsentUpdate(analytics: true, anonId: "abcdefghijklmnop"))), shape(.systemNotice()),
        shape(.returnTarget("/t/friday-arena")),
        shape(.membership()), shape(.billingDetails()), shape(.refreshBilling()), shape(.activation(force: true)),
        shape(.applePurchase(signedTransaction: "eyJhbGciOiJFUzI1NiJ9.eyJhIjoxfQ." + String(repeating: "c2ln", count: 10))), shape(.billingPortal(returnPath: "/settings")),
        shape(.previewPlanChange(to: .yearly)), shape(.changePlan(to: .yearly)), shape(.cancelPlanChange()),
        shape(.cancelMembership(Cancellation(feedback: .unused))), shape(.resumeMembership(.pause)), shape(.pauseMembership()),
        shape(.updatePaymentMethod()), file(.invoice("pay_123")),
    ]

    static let all = games + account + play + train + review + learn + support

    /// Endpoints of the app whose good answer is not recorded: deleting the account always asks for the password again,
    /// and the last two show the same bodies as `GET /api/players/{username}` and `POST …/end`.
    static let notRecorded: Set<String> = [
        "DELETE /api/me", "GET /api/profile/\(ref)", "GET /api/train/sessions/\(ref)",
    ]

    /// The coach's two streams are read by `CoachClient`, the socket's key by RCRealtime.
    static let elsewhere: Set<String> = [
        "POST /api/coach/messages", "POST /api/coach/messages/{ref}/retry", "GET /api/socket-token", "PUT /avatar",
    ]

    /// Only the website, the servers or the other app call these.
    static let notOurs: Set<String> = [
        "POST /api/checkout", "GET /api/customer-portal", "GET /api/subscription", "GET /api/health", "GET /api/healthcheck",
        "GET /api/legacy/pickers", "POST /api/email/unsubscribe", "POST /api/session/clear", "GET /api/accounts/lichess/start",
        "GET /api/accounts/lichess/callback", "POST /api/me/push-subscriptions", "POST /api/billing/iap/google",
    ]
}

/// The recorded answers, read from the repository.
struct Recorded: Sendable {
    let scenario: String
    let method: String
    let path: String
    let query: [String: String]
    let file: String
    let status: Int
    let body: JSONValue

    var testDescription: String { "\(scenario)/\(file)" }
    var name: String { "\(method) \(path)" }

    static let scenarios: [String] = {
        struct Names: Decodable {
            struct Scenario: Decodable { var name: String }
            var scenarios: [Scenario]
        }
        return (try? RepoFiles.json(Names.self, "packages/native-fixtures/scenarios/index.json").scenarios.map(\.name)) ?? []
    }()

    static let all: [Recorded] = scenarios.flatMap { scenario -> [Recorded] in
        struct Index: Decodable {
            struct Route: Decodable {
                var method: String
                var path: String
                var query: [String: String]?
                var file: String
                var then: [String]?
            }
            var routes: [Route]
        }
        struct Answer: Decodable {
            var status: Int
            var body: JSONValue?
        }
        let folder = "packages/native-fixtures/scenarios/\(scenario)"
        guard let index = try? RepoFiles.json(Index.self, "\(folder)/index.json") else { return [] }
        return index.routes.flatMap { route in
            ([route.file] + (route.then ?? [])).compactMap { file in
                guard let answer = try? RepoFiles.json(Answer.self, "\(folder)/\(file)") else { return nil }
                return Recorded(
                    scenario: scenario, method: route.method, path: route.path, query: route.query ?? [:], file: file, status: answer.status, body: answer.body ?? .null)
            }
        }
    }

    /// The shapes that read this answer.
    func shapes(in all: [Shape] = Shapes.all) -> [Shape] {
        // A fixture for one ref or slug belongs to the endpoint that takes any.
        let same = all.filter { $0.method == method && ($0.path == path || Self.fits($0.path, path)) }
        let special = same.filter { $0.needs.map { query[$0] != nil } ?? false }
        if !special.isEmpty { return special }
        let exact = same.filter { $0.path == path && $0.needs == nil }
        return exact.isEmpty ? same.filter { $0.needs == nil } : exact
    }

    private static let samples: Set<String> = [
        Shapes.ref, Shapes.slug, Shapes.code, Shapes.code.lowercased(), Shapes.user, "m_abc", "pay_123", "12", "chesscom", "lichess", "terms",
    ]

    private static func fits(_ sample: String, _ path: String) -> Bool {
        let (a, b) = (sample.split(separator: "/"), path.split(separator: "/"))
        return a.count == b.count && zip(a, b).allSatisfy { $0 == $1 || samples.contains(String($0)) || ($1.hasPrefix("{") && $0 != "search") }
    }
}

extension JSONValue {
    /// Where `copy` lost something of this value: "items[0].title". Null and missing are the same, dates are equal when
    /// they are the same moment.
    func lost(in copy: JSONValue?, _ path: String = "") -> [String] {
        switch self {
        case .null: return []
        case .object(let object): return object.flatMap { key, value in value.lost(in: copy?[key], path.isEmpty ? key : "\(path).\(key)") }
        case .array(let list):
            guard let other = copy?.arrayValue, other.count == list.count else { return ["\(path): \(copy?.arrayValue?.count ?? 0) of \(list.count) rows"] }
            return zip(list, other).flatMap { $0.lost(in: $1, path + "[]") }
        case .int, .double: return doubleValue == copy?.doubleValue ? [] : [path]
        case .string(let text):
            if text == copy?.stringValue { return [] }
            if let date = Date(rcISO: text), let other = copy?.stringValue.flatMap(Date.init(rcISO:)), abs(date.timeIntervalSince(other)) < 0.001 { return [] }
            return ["\(path) (\(text.prefix(40)))"]
        case .bool: return self == copy ? [] : [path]
        }
    }

    /// Objects whose keys are data, so a new key comes with a value like the others.
    private static let maps: Set<String> = ["flags", "ratings", "plan", "checkpoints", "headers"]

    /// This value with an unknown field in every object.
    func withUnknownFields(_ name: String = "") -> JSONValue {
        switch self {
        case .object(let object):
            var next = Dictionary(uniqueKeysWithValues: object.map { ($0, $1.withUnknownFields($0)) })
            if !Self.maps.contains(name) { next["rcFieldOfTheFuture"] = ["a": [1, "b", nil]] }
            return .object(next)
        case .array(let list): return .array(list.map { $0.withUnknownFields() })
        default: return self
        }
    }

    /// Every place that holds a string, without the positions in lists.
    func stringPlaces(_ path: [String] = []) -> [[String]: String] {
        switch self {
        case .string(let text): [path: text]
        case .object(let object):
            object.reduce(into: [:]) { all, next in all.merge(next.value.stringPlaces(path + [next.key])) { a, _ in a } }
        case .array(let list): list.reduce(into: [:]) { all, next in all.merge(next.stringPlaces(path + ["[]"])) { a, _ in a } }
        default: [:]
        }
    }

    /// Changes the strings at one place, in every row.
    func replacingStrings(at path: ArraySlice<String>, with text: String) -> JSONValue {
        guard let step = path.first else { return stringValue == nil ? self : .string(text) }
        switch self {
        case .array(let list) where step == "[]": return .array(list.map { $0.replacingStrings(at: path.dropFirst(), with: text) })
        case .object(var object):
            guard let old = object[step] else { return self }
            object[step] = old.replacingStrings(at: path.dropFirst(), with: text)
            return .object(object)
        default: return self
        }
    }
}
