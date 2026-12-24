import AuthenticationServices
import CryptoKit
import Foundation
import RCData

/// Asks Lichess for read-only access: OAuth with PKCE in the system's sign-in sheet. Lichess answers with a code, and
/// our server turns the code into a link (ARCHITECTURE R8). The app never sees a Lichess token.
@MainActor
final class LichessSignIn: NSObject {
    enum Failure: Error, Equatable {
        /// The person closed the sheet.
        case cancelled
        /// Lichess came back without permission.
        case denied
        /// The answer does not belong to this request.
        case stale
        case unreachable
    }

    nonisolated static let scheme = "tech.playchess.app"
    /// One of the addresses that the server accepts.
    nonisolated static let redirect = "tech.playchess.app:/lichess"

    private var session: ASWebAuthenticationSession?

    func exchange(for config: AppConfig, context: LinkContext) async throws(Failure) -> LichessExchange {
        let request = LichessAuthorization(clientID: config.environment == .production ? "playchess.tech" : "replay-chess-dev")
        let answer: Result<URL, Failure> = await withCheckedContinuation { continuation in
            let session = ASWebAuthenticationSession(url: request.url, callbackURLScheme: Self.scheme) { url, error in
                if let url {
                    continuation.resume(returning: .success(url))
                } else {
                    let isCancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                    continuation.resume(returning: .failure(isCancelled ? .cancelled : .unreachable))
                }
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() { continuation.resume(returning: .failure(.unreachable)) }
        }
        session = nil
        let code = try request.code(from: try answer.get())
        return LichessExchange(code: code, codeVerifier: request.verifier, redirectUri: Self.redirect, context: context)
    }

    func cancel() {
        session?.cancel()
        session = nil
    }
}

extension LichessSignIn: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { .front }
}

/// One request for permission and the check of its answer.
struct LichessAuthorization {
    let verifier: String
    let state: String
    let url: URL

    init(clientID: String, verifier: String = Self.random(48), state: String = Self.random(24)) {
        self.verifier = verifier
        self.state = state
        var parts = URLComponents(string: "https://lichess.org/oauth")!
        parts.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: LichessSignIn.redirect),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "code_challenge", value: Self.encode(Data(SHA256.hash(data: Data(verifier.utf8))))),
            URLQueryItem(name: "state", value: state),
        ]
        url = parts.url!
    }

    func code(from answer: URL) throws(LichessSignIn.Failure) -> String {
        let items = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard value("state") == state else { throw .stale }
        guard let code = value("code"), !code.isEmpty else { throw .denied }
        return code
    }

    private static func random(_ count: Int) -> String {
        encode(Data((0..<count).map { _ in UInt8.random(in: .min ... .max) }))
    }

    /// base64url without padding
    private static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
