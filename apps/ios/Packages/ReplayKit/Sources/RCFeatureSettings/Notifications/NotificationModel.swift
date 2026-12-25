import Foundation
import Observation
import RCData

/// Push on this device, a test message, and the question about the time zone of the reminders.
@MainActor @Observable
final class NotificationModel {
    enum Push: Equatable { case off, on, denied, failed }

    struct ZoneQuestion: Equatable {
        var device: String
        var stored: String
    }

    private(set) var isAsking = false
    private(set) var isTesting = false
    private(set) var isMovingZone = false
    private(set) var zoneProblem: String?
    private(set) var testNote: String?
    /// The zone that the reminders use; nil for who has no training plan.
    private(set) var zone: String?
    private var didFail = false
    private var keptZone: KeptZone?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let deviceZone: String

    /// "Keep" hides the question about this pair of zones for 30 days.
    private struct KeptZone: Codable, Equatable {
        var device: String
        var stored: String
        var at: Date
    }

    init(services: AppServices, deviceZone: String = TimeZone.current.identifier) {
        self.services = services
        self.deviceZone = deviceZone
    }

    var push: Push {
        switch services.push.permission {
        case .denied: .denied
        case .notDetermined: .off
        case .allowed: services.push.isRegistered ? .on : didFail ? .failed : .off
        }
    }

    var canPush: Bool { push == .on }

    /// "New tournaments" is not offered: nothing sends it yet.
    var channels: [NotificationPreferences.ChannelKey] {
        [.challenge, .tournamentStart, .reviewReady, .mistakesDue, .weeklyProgress, .productNews]
            .filter { $0 != .tournamentStart || services.session.flag("tournaments-v3") }
    }

    func load() async {
        if let ref { keptZone = services.files.read(KeptZone.self, Self.keptZoneName, of: ref) }
        guard services.session.isMember, services.session.flag("train") else { return }
        zone = await services.api.cached(.trainPrefs())?.value.timeZone ?? zone
        zone = (try? await services.api.value(.trainPrefs()))?.timeZone ?? zone
    }

    func enable() async {
        guard !isAsking else { return }
        isAsking = true
        didFail = false
        let answer = await services.push.enable()
        didFail = answer == .allowed && !services.push.isRegistered
        isAsking = false
    }

    func disable() async {
        testNote = nil
        await services.push.disable()
    }

    /// To every iPhone and iPad of the person: the list does not say which entry is this device.
    func test() async {
        guard !isTesting else { return }
        isTesting = true
        testNote = nil
        defer { isTesting = false }
        do {
            let devices = try await services.api.value(.pushDevices()).items.filter { $0.platform == .iosApp && !$0.disabled }
            guard !devices.isEmpty else {
                testNote = "This device isn't registered any more. Turn push off and on again."
                return
            }
            for device in devices.prefix(3) { _ = try await services.api.value(.testPush(device.id)) }
            testNote = "Test sent. It should arrive in a few seconds."
        } catch {
            testNote = switch error.code {
            case .rateLimited: "That was the last test for now. Try again in \(Self.minutes(error.retryAfter))."
            case .conflict: "This device isn't registered any more. Turn push off and on again."
            case .offline: "You are offline. Try again when you have a connection."
            default: "Couldn't send the test. Try again."
            }
        }
    }

    private static func minutes(_ wait: Duration?) -> String {
        let count = max(1, Int((Double((wait ?? .seconds(3600)).components.seconds) / 60).rounded(.up)))
        return count == 1 ? "1 minute" : "\(count) minutes"
    }

    // MARK: - Time zone

    var zoneQuestion: ZoneQuestion? {
        guard let zone, zone != "UTC", !TimeZones.isSameClock(deviceZone, zone, at: services.clock.now) else { return nil }
        if let keptZone, keptZone.device == deviceZone, keptZone.stored == zone, services.clock.now.timeIntervalSince(keptZone.at) < 30 * 86_400 {
            return nil
        }
        return ZoneQuestion(device: deviceZone, stored: zone)
    }

    func keepZone() {
        guard let zone, let ref else { return }
        let kept = KeptZone(device: deviceZone, stored: zone, at: services.clock.now)
        keptZone = kept
        try? services.files.write(kept, Self.keptZoneName, of: ref)
    }

    func useDeviceZone() async {
        guard !isMovingZone else { return }
        isMovingZone = true
        zoneProblem = nil
        defer { isMovingZone = false }
        do {
            zone = try await services.api.value(.updateTrainPrefs(TrainPrefsPatch(timeZone: deviceZone))).timeZone
        } catch {
            if error.code != .cancelled { zoneProblem = "Couldn't change the time zone. Try again." }
        }
    }

    private var ref: String? { services.session.me?.user.ref }
    private static let keptZoneName = "kept-time-zone"

    /// The four times of the web, and the stored one when it is another.
    static func times(with stored: String) -> [String] {
        let offered = ["08:00", "13:00", "19:00", "21:30"]
        return offered.contains(stored) ? offered : (offered + [stored]).sorted()
    }
}
