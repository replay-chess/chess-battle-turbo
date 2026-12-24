import Foundation
import Observation

/// Planned work, and whether this version may still be used: `GET /api/system/notice`, plus what other answers say
/// (503 `maintenance`, 426 `client_upgrade_required`).
@MainActor @Observable
public final class SystemStatusStore: SystemStatusProtocol {
    public private(set) var notice: SystemNotice?
    public private(set) var updateRequired: UpdateRequirement?
    public private(set) var updateAvailable: UpdateRequirement?

    /// How often the notice is asked for while the app is closed for work.
    static let pollsEvery = Duration.seconds(60)
    /// How old the notice may be when the app comes back to the front.
    static let freshFor = Duration.seconds(300)

    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let version: String
    @ObservationIgnored private let clock: any Clock<Duration>
    @ObservationIgnored private var watch: Task<Void, Never>?
    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var askedAt: ContinuousClock.Instant?

    /// `version` is this app's, "1.2.0".
    public init(api: any APIClientProtocol, version: String, clock: any Clock<Duration> = ContinuousClock()) {
        self.api = api
        self.version = version
        self.clock = clock
    }

    /// Listens to what the other answers say.
    public func start(_ signals: AsyncStream<APIClient.Signal>) {
        watch?.cancel()
        watch = Task { [weak self] in
            for await signal in signals {
                switch signal {
                case .upgradeRequired(let requirement): self?.updateRequired = requirement
                case .maintenance: if self?.notice?.closesApp != true { await self?.refresh() }
                case .unauthorized, .paymentRequired: break
                }
            }
        }
    }

    /// The app came to the front.
    func refreshIfStale() async {
        if let askedAt, .now - askedAt < Self.freshFor { return }
        await refresh()
    }

    public func refresh() async {
        askedAt = .now
        guard let answer = try? await api.value(.systemNotice()) else {
            askedAt = nil
            return
        }
        notice = answer.notice
        if let client = answer.clients?.ios {
            updateRequired = Self.requirement(client.min, client, version)
            updateAvailable = Self.requirement(client.latest, client, version)
        }
        poll?.cancel()
        guard notice?.closesApp == true else { return }
        poll = Task { [weak self, clock] in
            guard (try? await clock.sleep(for: Self.pollsEvery)) != nil else { return }
            await self?.refresh()
        }
    }

    private static func requirement(_ wanted: String?, _ client: SystemStatusAnswer.Client, _ version: String) -> UpdateRequirement? {
        guard let wanted, isOlder(version, than: wanted) else { return nil }
        return UpdateRequirement(minVersion: wanted, storeUrl: client.storeUrl)
    }

    /// "1.9.0" is older than "1.10".
    static func isOlder(_ version: String, than other: String) -> Bool {
        func numbers(_ text: String) -> [Int] { text.split(separator: ".").map { Int($0.prefix(while: \.isNumber)) ?? 0 } }
        let (a, b) = (numbers(version), numbers(other))
        for i in 0..<max(a.count, b.count) {
            let (x, y) = (i < a.count ? a[i] : 0, i < b.count ? b[i] : 0)
            if x != y { return x < y }
        }
        return false
    }
}
