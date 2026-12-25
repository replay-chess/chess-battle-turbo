import Observation
import RCData
import RCDesign
import SwiftUI

/// "Confirm It's You": runs an action, and when the server or Clerk wants a fresh confirmation, asks for it and runs the
/// action once more.
@MainActor @Observable
final class StepUp {
    /// Drives the sheet.
    var isAsking = false
    private(set) var action = ""
    private(set) var stage: StepUpStage?
    private(set) var factor: StepUpFactor?
    private(set) var isChecking = false
    private(set) var isSending = false
    private(set) var problem: String?
    /// The seconds until another code can be sent.
    private(set) var resendIn = 0
    var secret = ""

    @ObservationIgnored let security: any AccountSecurity
    @ObservationIgnored private var waiting: CheckedContinuation<Bool, Never>?
    @ObservationIgnored private var countdown: Task<Void, Never>?

    init(security: any AccountSecurity) {
        self.security = security
    }

    /// `action` completes "To …, confirm it's you."
    func run<Value>(_ action: String, _ work: () async throws -> Value) async throws -> Value {
        do {
            return try await work()
        } catch {
            guard Self.wantsConfirmation(error) else { throw error }
        }
        self.action = action
        guard await ask() else { throw SecurityFailure.cancelled }
        await security.renewToken()
        do {
            return try await work()
        } catch {
            // Never a second question: something is wrong with the account's session.
            throw Self.wantsConfirmation(error) ? SecurityFailure.other : error
        }
    }

    static func wantsConfirmation(_ error: any Error) -> Bool {
        (error as? SecurityFailure) == .needsStepUp || (error as? APIError)?.code == .reverificationRequired
    }

    private func ask() async -> Bool {
        stage = nil
        factor = nil
        problem = nil
        secret = ""
        waiting?.resume(returning: false)
        waiting = nil
        isAsking = true
        return await withCheckedContinuation { waiting = $0 }
    }

    /// The sheet is on the screen.
    func begin() async {
        guard stage == nil else { return }
        problem = nil
        do {
            await take(try await security.beginStepUp())
        } catch {
            problem = Self.words(for: error)
        }
    }

    func choose(_ factor: StepUpFactor) async {
        self.factor = factor
        problem = nil
        secret = ""
        countdown?.cancel()
        resendIn = 0
        if factor.sendsCode { await send() }
    }

    func send() async {
        guard let factor, !isSending else { return }
        isSending = true
        defer { isSending = false }
        do {
            try await security.sendCode(for: factor, second: isSecond)
            problem = nil
            startCountdown()
        } catch {
            problem = Self.words(for: error)
        }
    }

    func confirm() async {
        guard let factor, !isChecking, !secret.isEmpty else { return }
        isChecking = true
        defer { isChecking = false }
        do {
            let next = try await security.confirm(factor, second: isSecond, with: secret)
            problem = nil
            await take(next)
        } catch {
            problem = Self.words(for: error)
            secret = ""
        }
    }

    /// The sheet left the screen: by the person, or because it is done.
    func closed() {
        countdown?.cancel()
        waiting?.resume(returning: stage == .done)
        waiting = nil
    }

    var factors: [StepUpFactor] {
        switch stage {
        case .first(let factors), .second(let factors): factors
        case .done, nil: []
        }
    }

    private var isSecond: Bool { if case .second = stage { true } else { false } }

    private func take(_ next: StepUpStage) async {
        stage = next
        if next == .done {
            isAsking = false
        } else if let first = factors.first {
            await choose(first)
        } else {
            factor = nil
            problem = "This account has no way to confirm it here. Sign out and sign in again, then try once more."
        }
    }

    private func startCountdown() {
        countdown?.cancel()
        resendIn = 45
        countdown = Task { [weak self] in
            while let left = self?.resendIn, left > 0 {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                self?.resendIn = left - 1
            }
        }
    }

    static func words(for failure: SecurityFailure) -> String {
        switch failure {
        case .wrongCode: "That code isn't right. Check it and try again."
        case .wrongPassword, .weakPassword, .shortPassword: "That password isn't right."
        case .expiredCode: "That code has expired. Send a new one."
        case .tooManyTries: "Too many tries. Wait a minute and try again."
        case .offline: "You are offline. Try again when you have a connection."
        default: "We couldn't confirm it's you. Try again."
        }
    }

    static let notDone = "You didn't confirm it's you, so nothing changed."
}

extension View {
    /// Shows the question of `stepUp` above this view. Put it inside a sheet when the action starts there, and then switch
    /// it off below the sheet: only one of them may answer.
    func asksToConfirm(_ stepUp: StepUp, isOn: Bool = true) -> some View { modifier(StepUpSheet(stepUp: stepUp, isOn: isOn)) }
}

private struct StepUpSheet: ViewModifier {
    let stepUp: StepUp
    let isOn: Bool

    func body(content: Content) -> some View {
        let isAsking = Binding { isOn && stepUp.isAsking } set: { if isOn { stepUp.isAsking = $0 } }
        content.rcSheet(isPresented: isAsking, title: "Security", onClosed: stepUp.closed) { StepUpForm(stepUp: stepUp) }
    }
}

private struct StepUpForm: View {
    @Bindable var stepUp: StepUp
    @State private var showsOthers = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text(verbatim: "Confirm It's You").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: "To \(stepUp.action), confirm it's you.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            if showsOthers {
                VStack(spacing: RCSpacing.s8) {
                    ForEach(stepUp.factors, id: \.self) { factor in
                        RCButton(factor.choice, kind: .secondary, fills: true) {
                            showsOthers = false
                            Task { await stepUp.choose(factor) }
                        }
                    }
                }
            } else if let factor = stepUp.factor {
                form(factor)
            } else if let problem = stepUp.problem {
                RCBanner(problem, kind: .bad)
                // The question itself did not arrive.
                if stepUp.stage == nil { RCButton("Try Again", kind: .secondary, fills: true) { Task { await stepUp.begin() } } }
            } else {
                HStack(spacing: RCSpacing.s12) {
                    RCSpinner()
                    Text(verbatim: "One moment…").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                }
                .frame(minHeight: RCSize.touchTarget)
            }
        }
        .task { await stepUp.begin() }
    }

    @ViewBuilder private func form(_ factor: StepUpFactor) -> some View {
        Text(verbatim: factor.instruction).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
        RCField(factor.fieldName, error: stepUp.problem) {
            switch factor {
            case .password:
                RCTextField("Password", text: $stepUp.secret, isSecret: true, isLarge: true).submitLabel(.done).onSubmit(confirm)
            case .backupCode: RCTextField("Backup code", text: $stepUp.secret, isLarge: true).submitLabel(.done).onSubmit(confirm)
            case .emailCode, .phoneCode, .authenticator: RCCodeField(code: $stepUp.secret) { _ in confirm() }
            }
        }
        RCButton("Confirm", size: .large, fills: true, isLoading: stepUp.isChecking, loadingTitle: "Checking…", action: confirm)
            .disabled(stepUp.secret.isEmpty)
        RCFlow(spacing: RCSpacing.s16, rowSpacing: 0) {
            if factor.sendsCode {
                RCButton(stepUp.resendIn > 0 ? AccountText.resend(in: stepUp.resendIn) : "Send a New Code", kind: .text) {
                    Task { await stepUp.send() }
                }
                .disabled(stepUp.resendIn > 0 || stepUp.isSending)
            }
            if stepUp.factors.count > 1 { RCButton("Use Another Method", kind: .text) { showsOthers = true } }
        }
    }

    private func confirm() { Task { await stepUp.confirm() } }
}

extension StepUpFactor {
    fileprivate var instruction: String {
        switch self {
        case .emailCode(_, let hint): "We sent a 6-digit code to \(hint ?? "your email")."
        case .phoneCode(_, let hint): "We texted a 6-digit code to \(hint ?? "your phone")."
        case .password: "Enter your password."
        case .authenticator: "Enter the 6-digit code from your authenticator app."
        case .backupCode: "Enter one of your backup codes."
        }
    }

    fileprivate var choice: String {
        switch self {
        case .emailCode(_, let hint): "Email a code\(hint.map { " to \($0)" } ?? "")"
        case .phoneCode(_, let hint): "Text a code\(hint.map { " to \($0)" } ?? "")"
        case .password: "Use your password"
        case .authenticator: "Use your authenticator app"
        case .backupCode: "Use a backup code"
        }
    }

    fileprivate var fieldName: String { self == .password ? "Password" : "Code" }
}
