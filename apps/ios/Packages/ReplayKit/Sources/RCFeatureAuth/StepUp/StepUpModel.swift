import Foundation
import Observation
import RCData

/// One run of "Confirm It’s You" (docs/native/analysis/02 §2.6).
@MainActor @Observable
final class StepUpModel {
    enum State: Hashable {
        case loading
        /// The ways did not arrive.
        case failed(String)
        case asking(StepUpMethod)
        /// More than one way, and the person wants another one.
        case choosing
        case unavailable
        case confirmed
    }

    let purpose: String
    private(set) var state = State.loading
    private(set) var methods: [StepUpMethod] = []
    private(set) var isBusy = false
    private(set) var isSending = false
    private(set) var note: String?
    private(set) var problem: String?
    var answer = "" { didSet { if answer != oldValue { problem = nil } } }

    private let gateway: any AuthGateway

    init(purpose: String, gateway: any AuthGateway) {
        self.purpose = purpose
        self.gateway = gateway
    }

    func start() async {
        state = .loading
        do throws(AuthFailure) { offer(try await gateway.startStepUp()) } catch { state = .failed(Self.message(error)) }
        if case .asking(let method) = state { await send(method) }
    }

    private func offer(_ next: [StepUpMethod]) {
        methods = next
        state = next.first.map { .asking($0) } ?? .unavailable
    }

    func choose(_ method: StepUpMethod) async {
        answer = ""
        problem = nil
        note = nil
        state = .asking(method)
        await send(method)
    }

    func showChoices() { if methods.count > 1, !isBusy { state = .choosing } }

    /// Sends the first code, or a new one.
    func sendAgain() async {
        guard case .asking(let method) = state, !isSending else { return }
        answer = ""
        await send(method)
        if problem == nil { note = "We sent a new code." }
    }

    private func send(_ method: StepUpMethod) async {
        guard method.sendsCode else { return }
        isSending = true
        defer { isSending = false }
        do throws(AuthFailure) { try await gateway.sendStepUpCode(method) } catch { problem = Self.message(error) }
    }

    func confirm() async {
        guard case .asking(let method) = state, !isBusy, !answer.isEmpty else { return }
        isBusy = true
        defer { isBusy = false }
        do throws(AuthFailure) {
            let second = try await gateway.confirmStepUp(method, answer: answer)
            answer = ""
            guard !second.isEmpty else { return state = .confirmed }
            note = nil
            offer(second)
            if let first = second.first { await send(first) }
        } catch {
            // The next code is typed at once, not after six deletes.
            if method != .password { answer = "" }
            problem = Self.message(error)
        }
    }

    var lead: String {
        guard case .asking(let method) = state else { return "To \(purpose), confirm it’s you." }
        let sent: String? =
            switch method {
            case .emailCode(_, let address): "We sent a 6-digit code to \(address)."
            case .phoneCode(_, let number): "We sent a 6-digit code to \(number)."
            case .authenticator: "Enter the code from your authenticator app."
            case .backupCode: "Enter one of your backup codes."
            case .password: nil
            }
        return ["To \(purpose), confirm it’s you.", sent].compactMap { $0 }.joined(separator: " ")
    }

    static func message(_ failure: AuthFailure) -> String {
        switch failure {
        case .wrongCode: "That code isn’t right. Check it and try again."
        case .wrongPassword: "That password isn’t right."
        case .expiredCode: "That code has expired. Send a new one."
        case .codeUsedUp, .tooManyAttempts: "Too many tries. Wait a minute and try again."
        case .unreachable: failure.message
        default: "We couldn’t confirm it’s you. Try again."
        }
    }
}

extension StepUpMethod {
    var title: String {
        switch self {
        case .emailCode(_, let address): "Email a code to \(address)"
        case .phoneCode(_, let number): "Text a code to \(number)"
        case .password: "Use your password"
        case .authenticator: "Use your authenticator app"
        case .backupCode: "Use a backup code"
        }
    }
}
