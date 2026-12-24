import Foundation
import RCTestSupport
import Testing

@testable import RCData

@Suite("Recorded answers")
struct FixtureTests {
    @Test("the package is there")
    func isThere() {
        #expect(Recorded.scenarios.count >= 20)
        #expect(Recorded.all.count > 400)
    }

    @Test("every endpoint of the apps has a model here, and every model has an answer")
    func coverage() {
        let known = Shapes.elsewhere.union(Shapes.notOurs)
        let withoutModel = Set(Recorded.all.filter { !known.contains($0.name) && $0.shapes().isEmpty }.map(\.name))
        #expect(withoutModel.sorted() == [])
        let answered = Recorded.all.filter { (200..<300).contains($0.status) }
        let withoutAnswer = Shapes.all.filter { shape in !answered.contains { !$0.shapes(in: [shape]).isEmpty } }
        #expect(Set(withoutAnswer.map { "\($0.method) \($0.path)" }).subtracting(Shapes.notRecorded).sorted() == [])
    }

    /// Reads each answer and writes it again: a field that is lost on the way is a field that the model does not know.
    @Test("every field of every answer is read")
    func fields() async throws {
        var problems: Set<String> = []
        for answer in Recorded.all where (200..<300).contains(answer.status) {
            guard let data = answer.body["data"] else { continue }
            await Task.yield()
            for shape in answer.shapes() where shape.name != "NoContent" && shape.name != "Data" {
                do {
                    for place in data.lost(in: try shape.roundTrip(data)) { problems.insert("\(shape.name): \(place)") }
                } catch {
                    problems.insert("\(shape.name) cannot read \(answer.testDescription): \(Self.place(error))")
                }
            }
        }
        let unexpected = problems.filter { problem in !Self.leftOut.contains { problem.hasPrefix($0) } }
            // A further page repeats the numbers and filters of the first; only its rows are new.
            .filter { !$0.hasPrefix("BankNextPage: ") || $0.hasPrefix("BankNextPage: rows") }
        #expect(unexpected.sorted() == [])
    }

    /// Known differences, each with its reason.
    static let leftOut: [String] = [
        // The old shape of the website's hook, next to the real one.
        "BillingRefreshed: legacy.",
        // The version of the notice's own shape.
        "SystemStatusAnswer: notice.v",
    ]

    @Test("fields of the future are ignored")
    func unknownFields() async {
        var refused: Set<String> = []
        for answer in Self.oneEach {
            guard let data = answer.body["data"] else { continue }
            await Task.yield()
            for shape in answer.shapes() where shape.name != "Data" {
                do { _ = try shape.roundTrip(data.withUnknownFields()) } catch { refused.insert("\(shape.name): \(Self.place(error))") }
            }
        }
        #expect(refused.sorted() == [])
    }

    /// Every string of every answer is replaced by a word that no build knows. Only a date, a side and a square pair may
    /// refuse it: they are not lists that grow.
    @Test("values of the future are read as unknown")
    func unknownValues() async {
        var refused: Set<String> = []
        for answer in Self.oneEach {
            guard let data = answer.body["data"] else { continue }
            await Task.yield()
            for shape in answer.shapes() where shape.name != "NoContent" && shape.name != "Data" {
                let places = data.stringPlaces().filter { Date(rcISO: $0.value) == nil && $0.value != "w" && $0.value != "b" }
                func change(_ value: JSONValue, _ place: [String]) -> JSONValue { value.replacingStrings(at: place[...], with: "word-of-the-future") }
                // All at once, and one by one only to name the culprit.
                if (try? shape.roundTrip(places.keys.reduce(data, change))) != nil { continue }
                for (place, text) in places where (try? shape.roundTrip(change(data, place))) == nil {
                    refused.insert("\(shape.name): \(place.joined(separator: ".")) (\(text.prefix(30)))")
                }
            }
        }
        #expect(refused.sorted() == [])
    }

    /// The first good answer of each endpoint.
    static let oneEach: [Recorded] = {
        var seen: Set<String> = []
        return Recorded.all.filter { (200..<300).contains($0.status) && $0.body["data"] != nil && seen.insert($0.name).inserted }
    }()

    @Test("every recorded failure has a code this build knows")
    func errors() throws {
        for answer in Recorded.all where answer.status >= 400 {
            let http = try #require(HTTPURLResponse(url: URL(string: "https://a.example")!, statusCode: answer.status, httpVersion: nil, headerFields: nil))
            let encoded = try JSONEncoder().encode(answer.body)
            let body = answer.body.stringValue.map { Data($0.utf8) } ?? encoded
            let error = APIError(response: http, body: body)
            #expect(error.status == answer.status)
            #expect(Self.codes.contains(error.code), "\(answer.testDescription): \(error.code.rawValue)")
            if answer.status == 402 { #expect(error.paywallReason != nil, "\(answer.testDescription)") }
        }
    }

    static let codes: Set<APIErrorCode> = [
        .invalidJSON, .validationFailed, .unauthorized, .subscriptionRequired, .paymentUpdateRequired, .forbidden, .reverificationRequired,
        .notFound, .conflict, .alreadySubscribed, .inFlight, .gone, .preconditionFailed, .payloadTooLarge, .idempotencyKeyReused,
        .illegalPosition, .illegalMoves, .clientUpgradeRequired, .rateLimited, .fairUseLimit, .internal, .upstreamUnavailable, .maintenance,
        .notConfigured, .unavailable,
    ]

    static func place(_ error: any Error) -> String {
        func path(_ c: DecodingError.Context) -> String { c.codingPath.map { $0.intValue == nil ? $0.stringValue : "[]" }.joined(separator: ".") }
        return switch error {
        case DecodingError.keyNotFound(let key, let c): "\(path(c)).\(key.stringValue) is missing"
        case DecodingError.typeMismatch(let type, let c): "\(path(c)) is no \(type)"
        case DecodingError.valueNotFound(let type, let c): "\(path(c)) is null, not \(type)"
        case DecodingError.dataCorrupted(let c): "\(path(c)): \(c.debugDescription)"
        default: "\(error)"
        }
    }
}
