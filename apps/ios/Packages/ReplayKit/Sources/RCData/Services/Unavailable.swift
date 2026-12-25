import Foundation
import Observation
import RCChess

// What a view gets when no services were put into its environment, and what the app uses for a part that is not there.
// Nothing here pretends to work: reads are empty and calls fail.

public struct UnavailableAPIClient: APIClientProtocol {
    public init() {}
    private var error: APIError { APIError(code: .unavailable, message: "No API client in this environment.") }

    public func send<Value: Decodable & Sendable>(_ request: APIRequest<Value>) async throws(APIError) -> APIResponse<Value> {
        throw error
    }
    public func data(_ request: APIRequest<Data>) async throws(APIError) -> APIResponse<Data> { throw error }
    public func events(_ request: APIRequest<ServerSentEvent>) -> AsyncThrowingStream<ServerSentEvent, any Error> {
        let error = error
        return AsyncThrowingStream { $0.finish(throwing: error) }
    }
}

/// Signed out, for good.
@MainActor @Observable
public final class SignedOutSession: SessionStoreProtocol {
    public init() {}
    public var state: SessionState { .signedOut }
    public var me: Me? { nil }
    public var loadError: APIError? { nil }
    public func refresh() async throws(APIError) { throw APIError(code: .unauthorized, status: 401) }
    public func update(_ change: @MainActor (inout Me) -> Void) {}
    public func signOut() async {}
}

/// Preferences that live as long as the process.
@MainActor @Observable
public final class InMemoryPreferences: PreferencesStoreProtocol {
    public private(set) var value: Preferences
    public private(set) var device: DevicePreferences
    public var sync: PreferencesSync { .idle }
    public var knowsConsent: Bool { true }

    public init(_ value: Preferences = Preferences(), device: DevicePreferences = DevicePreferences()) {
        self.value = value
        self.device = device
    }
    public func update(_ change: (inout Preferences) -> Void) { change(&value) }
    public func updateDevice(_ change: (inout DevicePreferences) -> Void) { change(&device) }
    public func retrySync() {}
}

@MainActor @Observable
public final class UnavailableRealtime: RealtimeProtocol {
    public init() {}
    public var status: RealtimeStatus { .idle }
    public func hold(_ kind: RealtimeHoldKind) -> RealtimeHold { RealtimeHold(kind: kind, onRelease: {}) }
    public func events(_ names: Set<String>) -> AsyncStream<RealtimeEvent> { AsyncStream { $0.finish() } }
    public func request(_ name: String, _ payload: JSONValue, timeout: Duration) async throws -> JSONValue {
        throw RealtimeError.notConnected
    }
    public func send(_ name: String, _ payload: JSONValue) {}
    public func reconnect() {}
}

public struct UnavailableEngine: EngineProtocol {
    public init() {}
    public func newGame() async {}
    public func search(_ search: EngineSearch) async throws -> [EngineLine] { throw EngineError.unavailable }
    public func stop() {}
}

@MainActor
public final class NoSounds: SoundPlaying {
    public init() {}
    public func prepare() {}
    public func play(_ cue: SoundCue, gain: Double) {}
}

@MainActor
public final class NoHaptics: HapticsPlaying {
    public init() {}
    public func play(_ cue: HapticCue) {}
}

@MainActor @Observable
public final class UnavailableOutbox: OutboxProtocol {
    public init() {}
    public var pendingCount: Int { 0 }
    public var blockedBy: APIError? { nil }
    public func enqueue(_ entry: OutboxEntry) async throws { throw APIError(code: .unavailable) }
    public func flush() async {}
    public func receipts() -> AsyncStream<OutboxReceipt> { AsyncStream { $0.finish() } }
}

public struct NoAnalytics: AnalyticsProtocol {
    public init() {}
    public func capture(_ event: String, _ properties: [String: JSONValue]) {}
    public func screen(_ name: String) {}
    public func identify(_ ref: String?) {}
    public func setConsent(_ consent: DevicePreferences.Consent?) {}
    public func report(_ error: any Error, context: String) {}
}

@MainActor @Observable
public final class UnavailablePush: PushProtocol {
    public init() {}
    public var permission: PushPermission { .denied }
    public var isRegistered: Bool { false }
    public func enable() async -> PushPermission { .denied }
    public func disable() async {}
    public func detach() async {}
}
