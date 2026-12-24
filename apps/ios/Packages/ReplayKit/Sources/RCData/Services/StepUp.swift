import SwiftUI

/// Asks the person to prove that it is them, right before something that cannot be taken back
/// (docs/native/analysis/02 §2.6). The sign-in feature shows the sheet "Confirm It’s You"; any screen can ask:
///
///     @Environment(\.stepUp) private var stepUp
///     try await stepUp.confirmed(to: "delete your account") { () async throws(APIError) in
///         try await services.api.send(.deleteAccount(…))
///     }
@MainActor
public protocol StepUpProviding: Sendable {
    /// `purpose` completes the sentence "To …, confirm it’s you." Shown above whatever is on screen, sheets too.
    func confirm(to purpose: String) async -> StepUpAnswer
}

public enum StepUpAnswer: Hashable, Sendable {
    /// Proven, and the next request carries a new token.
    case confirmed
    /// The person closed the sheet. Say "You didn’t confirm it’s you, so nothing changed."
    case cancelled
    /// This account has nothing to confirm with here.
    case unavailable
}

extension StepUpProviding {
    /// Runs `work`. When the server wants a fresh confirmation first (403 `reverification_required`), asks for it and runs
    /// `work` once more. Closing the sheet throws `.cancelled`.
    public func confirmed<Value: Sendable>(
        to purpose: String, _ work: @MainActor () async throws(APIError) -> Value
    ) async throws(APIError) -> Value {
        do { return try await work() } catch {
            guard error.code == .reverificationRequired else { throw error }
            switch await confirm(to: purpose) {
            case .confirmed: return try await work()
            case .cancelled: throw APIError(code: .cancelled, message: "You didn’t confirm it’s you, so nothing changed.")
            case .unavailable: throw error
            }
        }
    }
}

/// Outside the app nobody can be asked.
public struct UnavailableStepUp: StepUpProviding {
    public init() {}
    public func confirm(to purpose: String) async -> StepUpAnswer { .unavailable }
}

private struct StepUpKey: EnvironmentKey {
    static let defaultValue: any StepUpProviding = MainActor.assumeIsolated { UnavailableStepUp() }
}

extension EnvironmentValues {
    public var stepUp: any StepUpProviding {
        get { self[StepUpKey.self] }
        set { self[StepUpKey.self] = newValue }
    }
}
