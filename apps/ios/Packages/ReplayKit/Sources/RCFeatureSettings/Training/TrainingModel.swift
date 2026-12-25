import Foundation
import Observation
import RCData

/// The daily plan as the page edits it.
struct TrainingPlan: Equatable {
    var timeZone = "UTC"
    var dayStartHour = 4
    var releaseHour = 8
    var bankDailyCap = 10
    var newPerDay = 5
    var autoGrade = true
}

extension TrainingPlan {
    init(_ prefs: TrainPrefs) {
        self.init(
            timeZone: prefs.timeZone, dayStartHour: prefs.dayStartHour, releaseHour: prefs.releaseHour, bankDailyCap: prefs.bankDailyCap,
            newPerDay: prefs.newPerDay, autoGrade: prefs.autoGrade)
    }
}

/// The daily plan and the scope of the weakness profile. A change shows at once, waits 400 ms for the next one, and goes
/// back with a word when the server refuses it.
@MainActor @Observable
final class TrainingModel {
    enum State: Equatable { case loading, loaded, failed }

    private(set) var state = State.loading
    private(set) var prefs = TrainingPlan()
    private(set) var showsSaved = false
    /// Under "New positions per day".
    private(set) var capProblem: String?

    // The weakness profile
    private(set) var hasScope = false
    private(set) var scopeLabel = ""
    var speeds: Set<WeaknessProfile.Speed> = [.blitz, .rapid]
    var months = 6
    private(set) var isRecomputing = false
    private(set) var recomputeNote: String?
    private(set) var retryAt: Date?

    /// What the server has.
    @ObservationIgnored private var saved: TrainingPlan?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var isSaving = false
    @ObservationIgnored private var fading: Task<Void, Never>?
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let delay: Duration
    @ObservationIgnored var say: @MainActor (String, Bool) -> Void = { _, _ in }

    init(services: AppServices, delay: Duration = .milliseconds(400)) {
        self.services = services
        self.delay = delay
    }

    static let caps = [5, 10, 15, 20, 25, 30]
    static let newCounts = [0, 3, 5, 10]
    static let releaseHours = Array(6...12)
    static let dayStarts = Array(0...6)

    var showsWeakness: Bool { services.session.flag("weakness") }

    func load() async {
        if saved == nil, let copy = await services.api.cached(.trainPrefs())?.value { take(copy) }
        do {
            let fresh = try await services.api.value(.trainPrefs().reloading())
            // A change that is on its way stays.
            if saved == nil || saved == prefs { take(fresh) }
        } catch {
            if error.code != .cancelled, saved == nil { state = .failed }
        }
        guard showsWeakness, !hasScope, let profile = try? await services.api.value(.weakness()) else { return }
        speeds = Set(profile.scope.timeClasses).subtracting([.unknown])
        if [3, 6, 12].contains(profile.scope.months) { months = profile.scope.months }
        scopeLabel = profile.scopeLabel
        hasScope = true
    }

    private func take(_ answer: TrainPrefs) {
        prefs = TrainingPlan(answer)
        saved = prefs
        state = .loaded
    }

    func change(_ edit: (inout TrainingPlan) -> Void) {
        let before = prefs
        edit(&prefs)
        // Never more new positions than positions.
        if prefs.newPerDay > prefs.bankDailyCap {
            if prefs.newPerDay != before.newPerDay {
                prefs = before
                capProblem = "Use no more than \(before.bankDailyCap)."
                return
            }
            prefs.newPerDay = Self.newCounts.last { $0 <= prefs.bankDailyCap } ?? 0
        }
        capProblem = nil
        timer?.cancel()
        timer = Task {
            guard (try? await Task.sleep(for: delay)) != nil else { return }
            await save()
        }
    }

    /// One request at a time: what changes meanwhile goes with the next one.
    private func save() async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        while let before = saved, before != prefs {
            let sent = prefs
            do {
                let answer = TrainingPlan(try await services.api.value(.updateTrainPrefs(Self.patch(from: before, to: sent))))
                saved = answer
                if prefs == sent { prefs = answer }
                flashSaved()
            } catch {
                // A newer choice is still worth a try.
                guard prefs == sent else { continue }
                prefs = before
                if error.code == .validationFailed {
                    capProblem = "Use no more than \(before.bankDailyCap)."
                } else if error.code != .cancelled {
                    say("Couldn't save your training settings. Try again.", false)
                }
            }
        }
    }

    static func patch(from old: TrainingPlan, to new: TrainingPlan) -> TrainPrefsPatch {
        TrainPrefsPatch(
            timeZone: old.timeZone == new.timeZone ? nil : new.timeZone, dayStartHour: old.dayStartHour == new.dayStartHour ? nil : new.dayStartHour,
            releaseHour: old.releaseHour == new.releaseHour ? nil : new.releaseHour,
            bankDailyCap: old.bankDailyCap == new.bankDailyCap ? nil : new.bankDailyCap,
            newPerDay: old.newPerDay == new.newPerDay ? nil : new.newPerDay, autoGrade: old.autoGrade == new.autoGrade ? nil : new.autoGrade)
    }

    private func flashSaved() {
        showsSaved = true
        fading?.cancel()
        fading = Task {
            try? await Task.sleep(for: .milliseconds(2600))
            if !Task.isCancelled { showsSaved = false }
        }
    }

    func toggle(_ speed: WeaknessProfile.Speed) {
        // One speed at least stays.
        if speeds.contains(speed) { if speeds.count > 1 { speeds.remove(speed) } } else { speeds.insert(speed) }
        recomputeNote = nil
    }

    func recompute() async {
        guard !isRecomputing else { return }
        isRecomputing = true
        recomputeNote = nil
        defer { isRecomputing = false }
        do {
            _ = try await services.api.value(
                .recomputeWeakness(speeds: WeaknessProfile.Speed.allCases.filter(speeds.contains), months: months))
            recomputeNote = "Saved. Your weakness profile is updating."
        } catch {
            if error.code == .rateLimited {
                retryAt = services.clock.now.addingTimeInterval(TimeInterval((error.retryAfter ?? .seconds(600)).components.seconds))
            } else if error.code != .cancelled {
                say("Couldn't update your weakness profile. Try again.", false)
            }
        }
    }

    /// "You can change this again in 9 minutes."
    var cooldown: String? {
        guard let retryAt, retryAt > services.clock.now else { return nil }
        let minutes = max(1, Int((retryAt.timeIntervalSince(services.clock.now) / 60).rounded(.up)))
        return "You can change this again in \(minutes) \(minutes == 1 ? "minute" : "minutes")."
    }
}
