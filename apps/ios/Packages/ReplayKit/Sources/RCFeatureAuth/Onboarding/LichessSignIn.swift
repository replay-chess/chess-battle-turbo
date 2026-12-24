import CryptoKit
import Foundation
import RCData

#if os(iOS)
import AuthenticationServices
import UIKit
#endif

/// Asks Lichess for read-only access (OAuth with PKCE, no scope). Lichess answers with a code, and our server turns the
/// code into a link (ARCHITECTURE R8): the app never sees a Lichess token.
@MainActor
protocol LichessAsking {
    func ask(_ request: LichessRequest) async throws(LichessFailure) -> URL
}

enum LichessFailure: Error, Hashable {
    /// The person closed the sheet: no error.
    case cancelled
    /// Lichess came back without permission.
    case denied
    /// The answer does not belong to this request.
    case stale
    case unreachable
}

/// One request for permission and the check of its answer.
struct LichessRequest: Hashable, Sendable {
    static let scheme = "tech.playchess.app"
    /// One of the addresses that the server accepts.
    static let redirect = "tech.playchess.app:/lichess"

    let verifier: String
    let state: String
    let url: URL

    init(environment: AppEnvironment, verifier: String = Self.random(48), state: String = Self.random(24)) {
        self.verifier = verifier
        self.state = state
        var parts = URLComponents(string: "https://lichess.org/oauth")!
        parts.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: environment == .production ? "playchess.tech" : "replay-chess-dev"),
            URLQueryItem(name: "redirect_uri", value: Self.redirect),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "code_challenge", value: Self.challenge(verifier)),
            URLQueryItem(name: "state", value: state),
        ]
        url = parts.url!
    }

    func code(from answer: URL) throws(LichessFailure) -> String {
        let items = URLComponents(url: answer, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard value("state") == state else { throw .stale }
        guard let code = value("code"), !code.isEmpty else { throw .denied }
        return code
    }

    func exchange(code: String, context: LinkContext) -> LichessExchange {
        LichessExchange(code: code, codeVerifier: verifier, redirectUri: Self.redirect, context: context)
    }

    static func challenge(_ verifier: String) -> String { encode(Data(SHA256.hash(data: Data(verifier.utf8)))) }

    private static func random(_ count: Int) -> String { encode(Data((0..<count).map { _ in UInt8.random(in: .min ... .max) })) }

    /// base64url without padding
    private static func encode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

#if os(iOS)
/// The system's sign-in sheet. It uses the Lichess login that the person's browser has already.
@MainActor
final class LichessSheet: NSObject, LichessAsking, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    func ask(_ request: LichessRequest) async throws(LichessFailure) -> URL {
        let answer: Result<URL, LichessFailure> = await withCheckedContinuation { continuation in
            // A session that cannot start may still call back: only the first answer counts.
            var isAnswered = false
            func finish(_ result: Result<URL, LichessFailure>) {
                guard !isAnswered else { return }
                isAnswered = true
                continuation.resume(returning: result)
            }
            let session = ASWebAuthenticationSession(url: request.url, callbackURLScheme: LichessRequest.scheme) { url, error in
                if let url { return finish(.success(url)) }
                let isCancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                finish(.failure(isCancelled ? .cancelled : .unreachable))
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() { finish(.failure(.unreachable)) }
        }
        session = nil
        return try answer.get()
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return scene?.keyWindow ?? scene.map(ASPresentationAnchor.init(windowScene:)) ?? ASPresentationAnchor()
    }
}
#endif

#if DEBUG
/// Lichess in fixture mode and in tests: says yes without a browser.
@MainActor
final class FixtureLichess: LichessAsking {
    var failure: LichessFailure?
    init(_ failure: LichessFailure? = nil) { self.failure = failure }

    func ask(_ request: LichessRequest) async throws(LichessFailure) -> URL {
        if let failure { throw failure }
        return URL(string: "\(LichessRequest.redirect)?code=fixture&state=\(request.state)")!
    }
}
#endif
