import Foundation
import Observation

/// Planned work on the server (`SystemNoticeV1`, `packages/contracts/src/http/system.ts`).
public struct SystemNotice: Codable, Hashable, Sendable {
    public enum Mode: String, UnknownDecodable { case scheduled, active, resolved, unknown }
    public enum Area: String, UnknownDecodable { case all, online, coach, `import`, unknown }

    public var id: String
    public var mode: Mode
    public var startsAt: Date
    public var endsAt: Date
    public var message: String
    public var affects: [Area]
    public var statusUrl: String?

    public init(id: String, mode: Mode, startsAt: Date, endsAt: Date, message: String, affects: [Area], statusUrl: String? = nil) {
        self.id = id
        self.mode = mode
        self.startsAt = startsAt
        self.endsAt = endsAt
        self.message = message
        self.affects = affects
        self.statusUrl = statusUrl
    }

    /// The whole service is down now, so the app shows the maintenance screen.
    public var closesApp: Bool { mode == .active && affects.contains(.all) }
}

/// This build is older than the server accepts (426 `client_upgrade_required`, or the socket's `upgrade_required`).
public struct UpdateRequirement: Codable, Hashable, Sendable {
    public var minVersion: String?
    public var storeUrl: String?

    public init(minVersion: String? = nil, storeUrl: String? = nil) {
        self.minVersion = minVersion
        self.storeUrl = storeUrl
    }
}

/// What the server says about itself. The shell covers the app when `updateRequired` is set or the notice closes the app.
@MainActor
public protocol SystemStatusProtocol: AnyObject, Observable, Sendable {
    var notice: SystemNotice? { get }
    var updateRequired: UpdateRequirement? { get }
    /// A newer version is in the store; this one still works.
    var updateAvailable: UpdateRequirement? { get }
    /// `GET /api/system/notice`: at launch, on foreground when older than 5 minutes, when the socket is back.
    func refresh() async
}

extension SystemStatusProtocol {
    public var updateAvailable: UpdateRequirement? { nil }
}

/// Knows nothing, so it never covers the app.
@MainActor @Observable
public final class UnknownSystemStatus: SystemStatusProtocol {
    public init() {}
    public var notice: SystemNotice? { nil }
    public var updateRequired: UpdateRequirement? { nil }
    public func refresh() async {}
}
