import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureReview

@MainActor
@Suite("Review")
struct ReviewTests {
    private func open(_ ref: String, scenario: String = "member-default", moment: Int? = nil) async throws -> (ReviewModel, FixtureData) {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        let model = ReviewModel(ReviewLink(ref: ref, moment: moment), services: AppServices(data), clock: InstantClock())
        await model.appeared()
        return (model, data)
    }

    @Test("a reviewed game opens at its last move")
    func done() async throws {
        let (model, _) = try await open(Refs.loss)
        #expect(model.stage == .done)
        #expect(model.moments.count == 3)
        #expect(model.ply == (model.line?.moves.count ?? 0) - 1)
        #expect(model.evaluation != nil)
        #expect(model.canAskCoach)
        model.show(32)
        #expect(model.moveLine?.move == "17.b3")
        #expect(model.moveLine?.judgement == .inaccuracy)
        #expect(model.coachLink.ply == 32 && model.coachLink.explain)
    }

    @Test("the states of the analysis")
    func stages() async throws {
        #expect(try await open(Refs.running).0.stage == .running)
        #expect(try await open(Refs.queued).0.stage == .queued(etaSec: 95))
        #expect(try await open(Refs.skipped).0.stage == .skipped)
        #expect(try await open(Refs.failed).0.stage == .failed(retryable: true, retryAt: nil))
        #expect(try await open(Refs.failed).0.failure?.failedAtPly == 21)
    }

    @Test("opening an unreviewed game asks for its analysis")
    func requests() async throws {
        let (model, data) = try await open(Refs.unrequested)
        #expect(model.stage?.isWorking == true)
        #expect(data.transport.requests.contains { $0.contains("/analyse") })
    }

    @Test("grades arrive while the analysis runs")
    func progress() async throws {
        let (model, _) = try await open(Refs.running)
        #expect(model.grades?.gradedPlies == 14)
        #expect(model.progress.percent == 42)
        model.take(
            RealtimeEvent(
                name: "analysis:progress",
                payload: [
                    "gameRef": .string(Refs.running), "from": 14, "gradedPlies": 16, "totalPlies": 33, "evals": [20, 30], "best": "e2e4 e7e5", "j": "bB",
                ]))
        #expect(model.grades?.gradedPlies == 16)
        model.take(RealtimeEvent(name: "analysis:writing", payload: ["gameRef": .string(Refs.running), "at": 1, "of": 4]))
        #expect(model.stage == .writing(.init(done: 1, of: 4)))
        // Another game's events are not ours.
        model.take(RealtimeEvent(name: "analysis:failed", payload: ["gameRef": "x", "gradedPlies": 1, "totalPlies": 2, "failedAtPly": 1, "retryable": true, "code": "internal"]))
        #expect(model.stage == .writing(.init(done: 1, of: 4)))
    }

    @Test("a retry goes back to waiting")
    func retry() async throws {
        let (model, data) = try await open(Refs.failed)
        model.retry()
        #expect(model.stage?.isWorking == true)
        try await eventually { !model.isRetrying }
        #expect(data.transport.requests.contains { $0.contains("/retry") })
    }

    @Test("asks the server again when no events come")
    func polling() async throws {
        #expect(ReviewModel.offlineChecks.contains(5) && !ReviewModel.offlineChecks.contains(3))
        #expect(ReviewModel.offlineChecks.max() ?? 0 <= 183)
        #expect(ReviewModel.checkpoint(after: 14, of: 33) == 20)
        #expect(ReviewModel.checkpoint(after: 200, of: 400) == 240)
        let (model, data) = try await open(Refs.running)
        let poll = Task { await model.poll { false } }
        try await eventually { data.transport.requests.contains { $0.contains("/status") } }
        poll.cancel()
    }

    @Test("somebody else's game, no membership, no connection")
    func refusals() async throws {
        #expect(try await open("nope").0.phase == .missing)
        let (offline, data) = try await open(Refs.loss)
        data.transport.setOffline(true)
        await offline.load()
        #expect(offline.phase == .ready && offline.isStale)
    }

    // MARK: Moments

    @Test("wrong, then right: found on retry; every step is told to the server")
    func walk() async throws {
        let (model, data) = try await open(Refs.loss)
        model.startReview()
        let walk = try #require(model.walk)
        #expect(walk.index == 0 && walk.run.isAsking)
        walk.play(try #require(UCIMove("a2a3")))
        #expect(walk.run.isAsking && walk.run.note != nil)
        walk.pick(.defend)
        #expect(walk.plan == .defend)
        walk.play(try #require(UCIMove("d1c1")))
        #expect(walk.run.result == .foundRetry)
        #expect(model.moments[0].result == .foundRetry)
        #expect(model.moments[0].attempts == 2)
        walk.go(to: 1)
        walk.reveal()
        #expect(model.moments[1].result == .revealed)
        try await eventually { data.transport.requests.contains { $0.contains("/progress") } }
    }

    @Test("resumes at the saved moment and goes back to the summary from the first")
    func resume() async throws {
        let (model, _) = try await open(Refs.partial)
        model.startReview()
        #expect(model.walk?.index == 1)
        model.previousMoment()
        #expect(model.walk?.index == 0)
        model.previousMoment()
        #expect(model.walk == nil)
        #expect(model.ply == model.moments[0].ply)
    }

    @Test("a link opens at its moment")
    func momentLink() async throws {
        #expect(try await open(Refs.loss, moment: 2).0.walk?.index == 2)
    }

    @Test("the bank switch changes at once and comes back when the server refuses")
    func bank() async throws {
        let (model, data) = try await open(Refs.loss, moment: 0)
        let walk = try #require(model.walk)
        #expect(walk.inBank[walk.moment.ply] == true)
        data.transport.setOffline(true)
        walk.setInBank(false)
        #expect(walk.inBank[walk.moment.ply] == false)
        try await eventually { walk.toast != nil }
        #expect(walk.inBank[walk.moment.ply] == true)
    }

    @Test("days inside a sentence")
    func days() {
        #expect(MomentWalk.dayInSentence("Tomorrow") == "tomorrow")
        #expect(MomentWalk.dayInSentence("Sunday") == "Sunday")
        #expect(MomentWalk.dayInSentence("Dec 27") == "Dec 27")
    }

    // MARK: Words

    @Test("the words of the web")
    func copy() async throws {
        #expect(ReviewCopy.queued(etaSec: 20) == "Waiting for the engine · about 20 s")
        #expect(ReviewCopy.queued(etaSec: 95) == "Waiting for the engine · about 2 min")
        #expect(ReviewCopy.queued(etaSec: nil) == "Waiting for the engine")
        #expect(ReviewCopy.shortOpening("Two Knights Defense: Main Line") == "Two Knights")
        #expect(ReviewCopy.accuracy(you: 85, opponent: nil) == "Accuracy 85")
        #expect(ReviewCopy.countdown(0) == "Trying again now.")
        let review = try #require(try await open(Refs.loss).0.review)
        #expect(ReviewCopy.pgnName(review) == "replaychess-knightowl_88-vs-tal_fan_77-2026-12-24.pgn")
        let clean = try #require(try await open(Refs.clean).0.review)
        #expect(ReviewCopy.cleanNote(clean).hasPrefix("No blunders, mistakes or misses."))
        #expect(!ReviewCopy.cleanNote(clean).contains("You kept the balance"))
    }

    // MARK: Complete

    @Test("the end of a review")
    func complete() async throws {
        let data = try FixtureData("member-default", speed: 1000)
        await data.started()
        func text(_ ref: String) async throws -> CompleteText {
            let model = CompleteModel(ref: ref, api: data.layer.api)
            await model.load()
            guard case .ready(let page) = model.phase else { throw APIError(code: .internal) }
            return CompleteText(page)
        }
        let partial = try await text(Refs.partial)
        #expect(partial.state == .partial && partial.open?.index == 1 && partial.open?.count == 1)
        #expect(partial.lead.hasPrefix("1 of 2 moments reviewed"))
        let clean = try await text(Refs.clean)
        #expect(clean.state == .clean && clean.primary == .playAgain)
        #expect(clean.tiles.map(\.label) == ["Accuracy", "To drill", "Brilliant"])
        #expect(CompleteText.primary(.drill(3)) == "Drill These 3 Mistakes · ~2 min")
        #expect(CompleteText.primary(.drill(1)) == "Drill This Mistake · ~1 min")
    }

    @Test("members only: no price, no trial")
    func members() {
        for reason in [PaywallReason.trialAvailable, .trialUsed, .expired, .paymentFailed, .paused] {
            let text = MembersOnlyText(reason)
            let all = "\(text.title) \(text.message) \(text.button)".lowercased()
            #expect(!all.contains("$") && !all.contains("trial") && !all.contains("day"))
        }
    }
}
