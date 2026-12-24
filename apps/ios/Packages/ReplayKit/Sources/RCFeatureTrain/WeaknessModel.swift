import Foundation
import Observation
import RCData
import RCRealtime

@MainActor @Observable
final class WeaknessModel {
    let profile: ScreenLoad<WeaknessProfile>
    let starter: SessionStarter
    /// It became ready while the person watched: the result waits for a tap.
    private(set) var justReady = false
    private(set) var isAsking = false
    private(set) var failures = 0
    /// The server asked to wait before the next try.
    private(set) var pausedUntil: Date?
    @ObservationIgnored var say: (String, Bool) -> Void = { _, _ in }

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private var askedForOrphan = false
    @ObservationIgnored private var hasWatched = false
    @ObservationIgnored private var seen = 0

    init(_ services: AppServices) {
        self.services = services
        profile = ScreenLoad(services.api) { .weakness() }
        starter = SessionStarter(services)
    }

    /// Every new answer passes here.
    func changed(from old: WeaknessProfile?, to new: WeaknessProfile) async {
        // Only somebody who watched it being built is told; the copy on the device may be from last week.
        if new.status == .computing, profile.response?.isCached == false { hasWatched = true }
        if new.status == .ready, hasWatched { (justReady, hasWatched) = (true, false) }
        if let old, old.status == .ready, new.status == .ready, let before = old.top.first, let now = new.top.first, before.pattern != now.pattern {
            say("Your weakness profile changed: \(now.label) is now your top pattern.", false)
        }
        if new.status == .computing, new.progress?.orphaned == true, !askedForOrphan {
            askedForOrphan = true
            _ = try? await services.api.send(.recomputeWeakness())
        }
        await markSeen()
    }

    func showResult() async {
        justReady = false
        await markSeen()
    }

    /// Turns the dot on Train off, once for each version.
    private func markSeen() async {
        guard let value = profile.value, value.status != .computing, !justReady, value.version > value.seenVersion, value.version > seen else { return }
        seen = value.version
        services.session.update {
            $0.badges?.weaknessReady = false
            if ($0.badges?.bankDue ?? 0) == 0 { $0.badges?.trainDot = false }
        }
        _ = try? await services.api.send(.weaknessSeen(version: value.version))
    }

    // MARK: Building again

    /// Shows the first stage at once and goes back when the server says no.
    func retry() async {
        guard !isAsking, let before = profile.value else { return }
        isAsking = true
        defer { isAsking = false }
        let done = min(100, 100 * min(before.games.analysed, WeaknessText.shown) / WeaknessText.shown)
        let pct = Int((15 + 0.7 * Double(done) + (done >= 100 ? 1 : 0)).rounded())
        profile.edit {
            $0.status = .computing
            $0.failure = nil
            $0.progress?.pct = pct
            $0.progress?.etaSec = nil
        }
        do throws(APIError) {
            _ = try await services.api.send(.recomputeWeakness())
            await profile.load(fresh: true)
        } catch {
            failures += 1
            profile.edit { $0 = before }
            if error.code == .rateLimited {
                pausedUntil = Date.now.addingTimeInterval(Double((error.retryAfter ?? .seconds(60)).components.seconds))
            } else {
                say(TrainText.failure(error, "Couldn’t rebuild your profile"), true)
            }
        }
    }

    func includeBullet() async {
        guard !isAsking else { return }
        isAsking = true
        defer { isAsking = false }
        do throws(APIError) {
            _ = try await services.api.send(.recomputeWeakness(speeds: [.bullet, .blitz, .rapid]))
            await profile.load(fresh: true)
        } catch { say(TrainText.failure(error, "Couldn’t rebuild your profile"), true) }
    }

    // MARK: News

    func listen() async {
        for await event in services.realtime.events(["weakness:progress", "weakness:ready", RealtimeEvent.resync]) { received(event) }
    }

    func received(_ event: RealtimeEvent) {
        let p = event.payload
        switch event.name {
        case "weakness:progress":
            guard profile.value?.status == .computing, profile.value?.progress != nil else { return profile.changed() }
            profile.edit { profile in
                guard var progress = profile.progress else { return }
                progress.pct = max(progress.pct, p["pct"]?.intValue ?? 0)
                progress.etaSec = p["etaSec"]?.intValue
                progress.stalled = p["stalled"]?.boolValue ?? false
                progress.analysed = p["analysed"]?.intValue ?? progress.analysed
                progress.target = p["target"]?.intValue ?? progress.target
                profile.progress = progress
            }
        case "weakness:ready": Task { await profile.load(fresh: true) }
        default: profile.changed()
        }
    }

    /// Without the socket somebody has to look: after 5 s, then every 3 s, then every 10 s, for 15 minutes.
    func poll() async {
        let start = ContinuousClock.now
        var looks = 0
        while !Task.isCancelled, start.duration(to: .now) < .seconds(900) {
            guard (try? await Task.sleep(for: looks == 0 ? .seconds(5) : looks <= 20 ? .seconds(3) : .seconds(10))) != nil else { return }
            looks += 1
            guard let value = profile.value, value.status == .computing || value.updating != nil else { return }
            if services.realtime.status != .live { await profile.load(fresh: true) }
        }
    }

    func start(_ row: WeaknessProfile.Row, size: Int, preview: DrillPreview) async -> TrainSession.ID? {
        await starter.start(.weakness(pattern: row.pattern, size: size, mix: preview.mixes), words: "Couldn’t start the drill") { say($0, true) }?.ref
    }
}
