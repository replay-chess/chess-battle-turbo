import AuthenticationServices

/// Asks Apple for a fresh authorisation code. The server needs it to end the app's access with Apple when an account
/// that signs in with Apple is deleted.
@MainActor
final class AppleConfirmation: NSObject {
    enum Answer: Equatable {
        case code(String)
        case cancelled
        /// Apple did not answer. The account can still be deleted; Apple's own list of apps then keeps the entry.
        case unavailable
    }

    private var waiting: CheckedContinuation<Answer, Never>?

    func ask() async -> Answer {
        let controller = ASAuthorizationController(authorizationRequests: [ASAuthorizationAppleIDProvider().createRequest()])
        controller.delegate = self
        controller.presentationContextProvider = self
        let answer = await withCheckedContinuation {
            waiting = $0
            controller.performRequests()
        }
        return withExtendedLifetime(controller) { answer }
    }

    private func finish(_ answer: Answer) {
        waiting?.resume(returning: answer)
        waiting = nil
    }
}

extension AppleConfirmation: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { .front }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        let data = (authorization.credential as? ASAuthorizationAppleIDCredential)?.authorizationCode
        finish(data.flatMap { String(data: $0, encoding: .utf8) }.map(Answer.code) ?? .unavailable)
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        finish((error as? ASAuthorizationError)?.code == .canceled ? .cancelled : .unavailable)
    }
}

extension ASPresentationAnchor {
    /// The window that the person looks at.
    @MainActor static var front: ASPresentationAnchor {
        #if canImport(UIKit)
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return scene?.keyWindow ?? scene.map(ASPresentationAnchor.init(windowScene:)) ?? ASPresentationAnchor()
        #else
        return ASPresentationAnchor()
        #endif
    }
}
