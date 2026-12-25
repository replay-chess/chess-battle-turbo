import ClerkKit
import Foundation
import RCData

/// The session of Clerk, for the API client and the session store (docs/native/analysis/02 §4). The sign-in screens talk
/// to `Clerk.shared` themselves; when they are done, this tells the rest of the app.
///
/// Clerk keeps the session in the keychain and reads it back while it is configured, so the state at launch is known
/// without a connection.
@MainActor
public final class ClerkAuthProvider: AuthProviding {
    /// Configures Clerk. Create one, at launch.
    public init(publishableKey: String) {
        Clerk.configure(
            publishableKey: publishableKey,
            // The app has its own update screen, and the privacy label names no usage data for Clerk.
            options: Clerk.Options(telemetryEnabled: false, updateRequiredViewEnabled: false))
    }

    /// Only an active session has tokens that the server accepts.
    private static var activeUserID: String? {
        guard let session = Clerk.shared.session, session.status == .active else { return nil }
        return session.user?.id
    }

    public func userID() async -> String? { Self.activeUserID }

    public func token(forceRefresh: Bool) async throws -> String? {
        guard Self.activeUserID != nil else { return nil }
        do {
            return try await Clerk.shared.auth.getToken(Session.GetTokenOptions(skipCache: forceRefresh))
        } catch let error as ClerkAPIError {
            // Clerk knows the session no more: it was ended elsewhere, or the account is gone.
            if ["authentication_invalid", "resource_not_found", "session_not_found", "signed_out"].contains(error.code) { return nil }
            throw APIError(code: .unavailable)
        }
    }

    /// Another person's session, without a sign-out in between, comes as false and then true.
    public nonisolated func signedInStates() -> AsyncStream<Bool> {
        AsyncStream { reader in
            let task = Task { @MainActor in
                let events = Clerk.shared.auth.events
                var user = Self.activeUserID
                reader.yield(user != nil)
                for await _ in events {
                    let next = Self.activeUserID
                    guard next != user else { continue }
                    if user != nil { reader.yield(false) }
                    if next != nil { reader.yield(true) }
                    user = next
                }
                reader.finish()
            }
            reader.onTermination = { _ in task.cancel() }
        }
    }

    /// Without a connection Clerk forgets the session on this device and then throws.
    public func signOut() async throws { try await Clerk.shared.auth.signOut() }

    #if DEBUG
    /// Signs in with a ticket of the Backend API, for tests against the dev server (docs/native/analysis/02 §12.2).
    public func signIn(ticket: String) async throws {
        // Clerk loses a sign-in that overtakes its own first requests: "complete", but no session. Only a script is so fast.
        for _ in 0..<150 where !Clerk.shared.isLoaded { try await Task.sleep(for: .milliseconds(100)) }
        _ = try await Clerk.shared.auth.signInWithTicket(ticket)
        guard Self.activeUserID != nil else { throw APIError(code: .unavailable) }
    }
    #endif
}
