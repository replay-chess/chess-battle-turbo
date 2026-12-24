import Foundation
import RCChess
import RCRealtime
import Testing

@testable import RCData
@testable import RCFeatureTrain

@MainActor
@Suite("The hub's words")
struct HubTextTests {
    private func today(_ change: (inout TrainToday) -> Void = { _ in }) async throws -> TrainToday {
        var today = try await AppServices.loadedFixtures("member-default").api.value(.trainToday())
        change(&today)
        return today
    }

    @Test("streak and minutes, also at night")
    func streak() async throws {
        let day = try await today {
            $0.streak.current = 2
            $0.plannedMinutes = 12
            $0.weekdayLabel = "Thursday"
        }
        #expect(HubText.streak(day) == "2-day streak" && HubText.minutes(day) == "12 min today")
        let night = try await today {
            $0.streak.current = 0
            $0.plannedMinutes = 12
            $0.weekdayLabel = "Wednesday’s plan"
        }
        #expect(HubText.streak(night) == "No streak yet" && HubText.minutes(night) == "12 min · Wednesday’s plan")
    }

    @Test("tags and spoken words of the steps")
    func steps() async throws {
        var step = try #require(try await today().plan.steps.first)
        step.title = "Review 3 due mistakes"
        step.subtitle = "Mistake Bank · ~2 min"
        step.estMin = 2
        step.status = .due
        #expect(HubText.tag(step, at: 0).text == "Due now")
        #expect(HubText.spoken(step, at: 0, of: 2) == "Step 1 of 2, due now: Review 3 due mistakes, Mistake Bank, about 2 minutes")
        step.status = .next
        #expect(HubText.tag(step, at: 1).text == "Step 2")
        step.status = .done
        #expect(HubText.tag(step, at: 1).text == "Done")
    }

    @Test("the line when nothing is due")
    func waiting() async throws {
        #expect(HubText.waiting(try await today()) == nil)
        let next = try await today {
            $0.state = .nothingDue
            $0.due.waitingLine = nil
            $0.nextBatch?.count = 3
            $0.nextBatch?.whenLabel = "tomorrow at 04:00"
        }
        #expect(HubText.waiting(next) == "Next 3 reviews arrive tomorrow at 04:00.")
        let one = try await today {
            $0.state = .nothingDue
            $0.due.waitingLine = nil
            $0.nextBatch?.count = 1
            $0.nextBatch?.whenLabel = "tomorrow at 04:00"
        }
        #expect(HubText.waiting(one) == "Next 1 review arrives tomorrow at 04:00.")
    }

    @Test("rows of all training")
    func rows() {
        #expect(HubText.bank(.init(due: 0, total: 0)) == "Mistakes from your games land here")
        #expect(HubText.bank(.init(due: 1, total: 1)) == "1 due · 1 position from your games")
        #expect(HubText.puzzles(.init(themes: [])) == "Pick a theme and start")
        #expect(HubText.puzzles(.init(themes: [.init(key: "fork", label: "Forks", pct: 62), .init(key: "pin", label: "Pins", pct: nil)])) == "Forks 62% · Pins New")
        #expect(HubText.openings(.init(due: 2, total: 4, nextDueLabel: nil)) == "2 due")
        #expect(HubText.openings(.init(due: 0, total: 4, nextDueLabel: "Sat")) == "Next due Sat")
        #expect(HubText.openings(.init(due: 0, total: 1, nextDueLabel: nil)) == "1 line saved")
    }

    @Test(
        "a training day starts at four, also when the clocks change",
        arguments: [
            ("2026-12-24T22:59:00Z", "2026-12-24"), ("2026-12-24T23:30:00Z", "2026-12-24"), ("2026-12-25T02:59:00Z", "2026-12-24"),
            ("2026-12-25T03:01:00Z", "2026-12-25"), ("2026-10-25T00:30:00Z", "2026-10-24"), ("2026-10-25T03:01:00Z", "2026-10-25"),
        ])
    func day(now: String, key: String) throws {
        let prefs = TrainToday.DayPrefs(timeZone: "Europe/Berlin", dayStartHour: 4, releaseHour: 4)
        #expect(TrainingDay.key(at: try Date(now, strategy: .iso8601), prefs) == key)
    }

    @Test("problems of a start")
    func problems() {
        #expect(SessionProblem(APIError(code: .rateLimited, retryAfter: .seconds(300)))?.message == "You’ve started a lot of sessions this hour. Try again in 5 minutes.")
        #expect(SessionProblem(APIError(code: .rateLimited, details: ["reason": "daily_puzzle_limit"]))?.title == "That’s Today’s Puzzles")
        #expect(SessionProblem(APIError(code: .upstreamUnavailable, details: ["kind": "disabled"]))?.title == "Puzzles Are Taking a Break")
        #expect(SessionProblem(APIError(code: .offline)) == nil)
        #expect(SessionProblem.when(nil) == "shortly" && SessionProblem.when(.seconds(40)) == "in a minute")
    }
}

@MainActor
@Suite("The Mistake Bank")
struct BankTests {
    private func page(_ change: (inout BankPage) -> Void = { _ in }) async throws -> BankPage {
        var page = try await AppServices.loadedFixtures("member-default").api.value(.bank())
        change(&page)
        return page
    }

    @Test("the five cases of the big button")
    func button() async throws {
        let page = try await page {
            $0.counts.due = 3
            $0.start = .init(kind: .new, ref: nil, remaining: nil, total: nil, n: 3)
        }
        #expect(BankRules.button(page, pool: page.rows, tab: .all, filter: BankFilter())?.title == "Review 3 Due · ~2 min")
        var resumed = page
        resumed.start = .init(kind: .resume, ref: "cabc", remaining: 4, total: 6, n: nil)
        #expect(BankRules.button(resumed, pool: page.rows, tab: .all, filter: BankFilter()) == .resume(ref: "cabc", title: "Continue Review · 4 Left · ~3 min"))
        let theme = BankFilter(theme: page.rows[0].theme.key)
        let due = Array(page.rows.filter(\.isDue).prefix(1))
        #expect(BankRules.button(page, pool: due, tab: .all, filter: theme)?.title == "Review 1 Due · ~1 min")
        let later = Array(page.rows.filter { !$0.isDue }.prefix(2))
        #expect(BankRules.button(page, pool: later, tab: .all, filter: theme)?.title == "Drill These 2 · Nothing Due")
        #expect(BankRules.button(page, pool: Array(later.prefix(1)), tab: .all, filter: theme)?.title == "Drill This Position · Nothing Due")
        var capped = page
        capped.counts.due = 0
        capped.start = nil
        #expect(BankRules.button(capped, pool: due, tab: .all, filter: theme)?.title == "Drill This Position · Cap Reached")
        #expect(BankRules.button(page, pool: [], tab: .all, filter: theme) == nil)
    }

    @Test("group headers, also when the day's cap holds cards back")
    func sections() async throws {
        let page = try await page()
        let due = page.rows.filter(\.isDue).count
        var counts = page.counts
        (counts.due, counts.dueRaw, counts.all) = (due, due, page.rows.count)
        #expect(BankRules.sections(page.rows, tab: .all, counts: counts, isFiltered: false).map(\.title) == ["Due today · \(due)", "Scheduled later · \(page.rows.count - due)"])
        #expect(BankRules.sections(page.rows, tab: .due, counts: counts, isFiltered: false).map(\.title) == [nil])
        counts.due = due - 1
        #expect(BankRules.sections(page.rows, tab: .due, counts: counts, isFiltered: false).first?.title == "Due · \(due) · \(due - 1) today, 1 on later days")
    }

    @Test("the head follows a removal at once")
    func removal() async throws {
        let page = try await page()
        let due = page.rows.filter(\.isDue).map(\.cardRef)
        #expect(BankRules.without(Set(due.prefix(1)), page).counts.all == page.counts.all - 1)
        let none = BankRules.without(Set(due), page)
        #expect(none.counts.due == 0 && none.state == .caughtUp)
        var small = page
        small.counts.all = 1
        small.rows = [page.rows[0]]
        #expect(BankRules.without([page.rows[0].cardRef], small).state == .empty)
    }

    @Test("Undo brings a row back; without it the server is told")
    func undo() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = BankModel(services, BankLink(), undoTime: .milliseconds(20))
        await model.whole.load()
        await model.loaded()
        let row = try #require(model.pool.first)
        model.remove(row)
        #expect(!model.pool.contains(row))
        model.undo(row)
        #expect(model.pool.contains(row))
        model.remove(row)
        try await Task.sleep(for: .milliseconds(200))
        #expect(!model.pool.contains(row))
    }

    @Test("filters work on the device when it has every row")
    func filter() async throws {
        let model = BankModel(try await AppServices.loadedFixtures("member-default"), BankLink())
        await model.whole.load()
        await model.loaded()
        #expect(model.isComplete)
        let theme = try #require(model.page?.facets.theme.first)
        model.choose(BankFilter(theme: theme.key))
        #expect(model.pool.count == theme.n && model.matching == theme.n)
        #expect(BankText.show(model.matching) == "Show \(theme.n) Positions")
        #expect(BankText.show(1) == "Show 1 Position" && BankText.show(nil) == "Show Positions")
    }

    @Test("caught up")
    func caughtUp() async throws {
        let page = try await page {
            $0.counts.cap = 20
            $0.counts.capRemaining = 9
            $0.nextBatch?.count = 5
            $0.nextBatch?.whenLabel = "tomorrow at 04:00"
        }
        #expect(BankText.caughtUp(page) == "You reviewed today’s 11 positions. The next batch of 5 arrives tomorrow at 04:00.")
    }
}

@MainActor
@Suite("The Weakness Profile")
struct WeaknessTests {
    private func row(_ inBank: Int, matchable: Bool = true, pattern: String = "fork") async throws -> WeaknessProfile.Row {
        var row = try #require(try await AppServices.loadedFixtures("member-default").api.value(.weakness()).top.first)
        (row.inBank, row.matchable, row.pattern, row.noun) = (inBank, matchable, pattern, "fork")
        return row
    }

    @Test(
        "what a drill holds",
        arguments: [
            (0, 10, true, true, 0, 10), (0, 10, false, true, 0, 10), (3, 10, true, true, 3, 7), (6, 10, true, true, 6, 4), (25, 10, true, true, 6, 4),
            (25, 20, true, true, 12, 8), (25, 20, false, true, 20, 0), (3, 10, false, true, 3, 0), (3, 10, true, false, 3, 0), (0, 10, true, false, 0, 0),
        ])
    func preview(inBank: Int, size: Int, mix: Bool, matchable: Bool, own: Int, puzzles: Int) async throws {
        let preview = DrillPreview(try await row(inBank, matchable: matchable), size: size, mix: mix, rating: 1512)
        #expect(preview.own == own && preview.puzzles == puzzles)
    }

    @Test("its words")
    func words() async throws {
        #expect(DrillPreview(try await row(6), size: 10, mix: true, rating: 1512).line == "6 from your games + 4 matched Lichess puzzles near 1512")
        #expect(DrillPreview(try await row(6), size: 10, mix: true, rating: 1512).button == "Start drill · 10 positions · ~5 min")
        #expect(DrillPreview(try await row(6), size: 10, mix: false, rating: 1512).line == "6 from your games only (6 in your bank)")
        #expect(DrillPreview(try await row(0), size: 10, mix: true, rating: nil).line == "10 matched Lichess puzzles at your level")
        #expect(DrillPreview(try await row(0), size: 10, mix: true, rating: nil).lock == "None of your fork positions are in your bank; this drill uses matched puzzles")
        #expect(DrillPreview(try await row(4, matchable: false, pattern: "rc:timePressure"), size: 10, mix: true, rating: nil).lock?.contains("no clock") == true)
        #expect(DrillPreview(try await row(0, matchable: false), size: 10, mix: true, rating: nil).total == 0)
    }

    @Test("time left, quarters, titles")
    func progress() {
        #expect(WeaknessText.eta(nil) == "Working…" && WeaknessText.eta(89) == "about a minute left")
        #expect(WeaknessText.eta(600) == "about 10 minutes left" && WeaknessText.eta(7200) == "about 2 hours left")
        #expect(WeaknessText.announcement(from: 24, to: 26) == "Profile 25% built")
        #expect(WeaknessText.announcement(from: 26, to: 40) == nil)
        #expect(WeaknessText.announcement(from: 90, to: 100) == "Your profile is ready")
        func title(_ analysed: Int, _ scope: Int) -> String {
            WeaknessText.insufficientTitle(.init(analysed: analysed, inScope: scope, pending: 0, required: 20, preliminaryFrom: 5))
        }
        #expect(title(0, 0).hasPrefix("Play or import 20 games"))
        #expect(title(19, 19).hasPrefix("1 more game and"))
        #expect(title(12, 12).hasPrefix("8 more games and"))
    }

    @Test("progress events only go forward")
    func events() async throws {
        let model = WeaknessModel(try await AppServices.loadedFixtures("member-default"))
        await model.profile.load()
        model.profile.edit {
            $0.status = .computing
            $0.progress = .init(pct: 40, etaSec: 100, stalled: false, orphaned: false, analysed: 8, target: 20, steps: [])
        }
        model.received(RealtimeEvent(name: "weakness:progress", payload: ["pct": 30, "etaSec": 50, "analysed": 9, "target": 20, "stalled": false]))
        #expect(model.profile.value?.progress?.pct == 40 && model.profile.value?.progress?.analysed == 9)
    }
}

@MainActor
@Suite("The summary and the themes")
struct SummaryTests {
    @Test("tiles and bars")
    func tiles() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        var summary = try await services.api.value(.endSession("cm76xmk8132a3dt002xld38bs", .done))
        summary.stats.skipped = 0
        #expect(SummaryModel.tiles(summary).map(\.label) == ["Solved", "First try", "With a hint"] || summary.variant == .perfect)
        summary.stats.skipped = 2
        summary.variant = .perfect
        #expect(SummaryModel.tiles(summary).map(\.label) == ["Solved", "First try", "Hints", "Skipped"])
        let rows = [SessionSummary.GradeCount(grade: .good, n: 1, intervalLabel: "4 days"), .init(grade: .again, n: 0, intervalLabel: "")]
        #expect(abs(SummaryModel.share(rows[0], in: rows) - 0.3) < 0.001)
    }

    @Test("seven themes first, the recommended ones on top")
    func themes() {
        let options = (0..<10).map {
            ThemeOption(key: "t\($0)", label: "T\($0)", group: $0 < 8 ? .tactics : .mates, pct: nil, attempts: 0, available: 5, recommended: $0 == 9)
        }
        let split = ThemePicker.split(options)
        #expect(split.first.count == 7 && split.first[0].key == "t9")
        #expect(split.groups.map(\.title) == ["Tactics", "Mates"])
        #expect(split.groups.flatMap(\.options).count == 3)
    }
}
