import RCData
import RCDesign
import SwiftUI

/// A new address, then the code that was sent to it.
struct EmailSheet: View {
    let model: AccountModel
    let done: @MainActor () -> Void

    @State private var email = ""
    @State private var code = ""
    @State private var sentTo: String?
    @State private var problem: String?
    @State private var isBusy = false
    @State private var isResending = false
    @State private var resendIn = 0
    /// How many codes went out: each one starts the wait for the next.
    @State private var sends = 0

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: "Change Your Email").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            if let sentTo {
                Text(verbatim: "We sent a 6-digit code to \(sentTo). Your old address keeps working until you confirm.")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                RCField("Verification code", error: problem) { RCCodeField(code: $code) { _ in confirm() } }
                RCButton("Confirm", size: .large, fills: true, isLoading: isBusy && !isResending, loadingTitle: "Checking…", action: confirm)
                    .disabled(code.count < 6 || isResending)
                RCButton(resendIn > 0 ? AccountText.resend(in: resendIn) : "Resend", kind: .text, action: resend)
                    .disabled(resendIn > 0 || isBusy)
            } else {
                Text(verbatim: "Your address now: \(model.email.map(SettingsSummary.masked) ?? "none")")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                RCField("New email address", error: problem) {
                    RCTextField("name@example.com", text: $email, isLarge: true)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        #endif
                        .submitLabel(.send)
                        .onSubmit(send)
                }
                RCButton("Send Code", size: .large, fills: true, isLoading: isBusy, loadingTitle: "Sending…", action: send).disabled(email.isEmpty)
            }
        }
        .asksToConfirm(model.stepUp)
        .task(id: sends) { await count() }
        .onChange(of: email) { problem = nil }
    }

    private func send() {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountText.looksLikeEmail(address) else {
            problem = "Enter an email address like name@example.com."
            return
        }
        guard address.lowercased() != model.email?.lowercased() else {
            problem = "That is already your email."
            return
        }
        run {
            try await model.stepUp.run("change your email") { try await model.security.startEmailChange(to: address) }
            sentTo = address
            sends += 1
        }
    }

    private func confirm() {
        run {
            try await model.stepUp.run("change your email") { try await model.security.confirmEmailChange(code: code) }
            done()
        }
    }

    private func resend() {
        isResending = true
        run {
            try await model.security.resendEmailCode()
            code = ""
            sends += 1
        }
    }

    private func count() async {
        guard sends > 0 else { return }
        resendIn = 45
        while resendIn > 0 {
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            resendIn -= 1
        }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !isBusy else { return }
        isBusy = true
        problem = nil
        Task {
            do {
                try await work()
            } catch {
                problem = Self.words(for: error as? SecurityFailure ?? .other)
                if (error as? SecurityFailure) == .wrongCode { code = "" }
            }
            isBusy = false
            isResending = false
        }
    }

    static func words(for failure: SecurityFailure) -> String {
        switch failure {
        case .emailTaken: "That email is already used by another account."
        case .emailInvalid: "Enter an email address like name@example.com."
        case .wrongCode, .expiredCode: "That code didn't work. Check it or resend."
        case .tooManyTries: "Too many tries. Wait a minute and try again."
        case .offline: "You are offline. Try again when you have a connection."
        case .cancelled: StepUp.notDone
        default: "Couldn't change your email. Try again."
        }
    }
}

/// A new password, and the current one when there is one.
struct PasswordSheet: View {
    let model: AccountModel
    let done: @MainActor () -> Void

    @State private var current = ""
    @State private var new = ""
    @State private var repeated = ""
    @State private var problem: Problem?
    @State private var isBusy = false
    /// The shortest password that Clerk takes. It names the number when it refuses a shorter one.
    @State private var least = 8

    struct Problem: Equatable {
        enum Field { case current, new, form }
        var field: Field
        var text: String
    }

    var body: some View {
        let hasPassword = model.methods.hasPassword
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: hasPassword ? "Change Password" : "Set a Password").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            if hasPassword {
                RCField("Current password", error: error(.current)) {
                    RCTextField("", text: $current, isSecret: true, isLarge: true).passwordField(isNew: false)
                }
            }
            RCField(
                "New password", hint: "At least \(least) characters. Signing in elsewhere ends on your other devices.", error: error(.new)
            ) { RCTextField("", text: $new, isSecret: true, isLarge: true).passwordField(isNew: true) }
            RCField("Repeat the new password") {
                RCTextField("", text: $repeated, isSecret: true, isLarge: true).passwordField(isNew: true).submitLabel(.done).onSubmit(save)
            }
            if let text = error(.form) { RCBanner(text, kind: .bad) }
            RCButton("Save Password", size: .large, fills: true, isLoading: isBusy, loadingTitle: "Saving…", action: save)
                .disabled(new.isEmpty || repeated.isEmpty || (hasPassword && current.isEmpty))
        }
        .asksToConfirm(model.stepUp)
    }

    private func error(_ field: Problem.Field) -> String? { problem?.field == field ? problem?.text : nil }

    private func save() {
        guard !isBusy else { return }
        problem = Self.check(new: new, repeated: repeated, least: least)
        guard problem == nil else { return }
        isBusy = true
        Task {
            do {
                try await model.stepUp.run("change your password") {
                    try await model.security.savePassword(current: model.methods.hasPassword ? current : nil, new: new)
                }
                done()
            } catch {
                let failure = error as? SecurityFailure ?? .other
                if case .shortPassword(let least?) = failure { self.least = least }
                problem = Self.problem(for: failure)
            }
            isBusy = false
        }
    }

    static func check(new: String, repeated: String, least: Int = 8) -> Problem? {
        if new.count < least { return Problem(field: .new, text: "Use at least \(least) characters.") }
        if new != repeated { return Problem(field: .new, text: "The two passwords don't match.") }
        return nil
    }

    static func problem(for failure: SecurityFailure) -> Problem {
        switch failure {
        case .wrongPassword: Problem(field: .current, text: "That isn't your current password.")
        case .shortPassword(let least): Problem(field: .new, text: "Use at least \(least ?? 8) characters.")
        case .weakPassword:
            Problem(field: .new, text: "Choose a stronger password: that one has appeared in a data breach or is too common.")
        case .tooManyTries: Problem(field: .form, text: "Too many tries. Wait a minute and try again.")
        case .offline: Problem(field: .form, text: "You are offline. Try again when you have a connection.")
        case .cancelled: Problem(field: .form, text: StepUp.notDone)
        default: Problem(field: .form, text: "Couldn't save your password. Try again.")
        }
    }
}

/// A new handle with a look whether it is free, while the person types.
struct UsernameSheet: View {
    let model: AccountModel
    let done: @MainActor () -> Void

    @State private var typed = ""
    @State private var hint: UsernameHint = .rule
    @State private var problem: String?
    @State private var isSaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: name.isEmpty ? "Choose Your Username" : "Change Your Username").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: "Your profile link is \(AccountText.host)/@\(name.isEmpty ? "you" : name). You can change it once every 30 days; the old link keeps working for 90 days.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            RCField("New username", error: problem ?? hint.error) {
                RCTextField("username", text: $typed, isLarge: true)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.asciiCapable)
                    #endif
                    .submitLabel(.done)
                    .onSubmit(save)
                    .accessibilityIdentifier("username-field")
            }
            if problem == nil, hint.error == nil {
                HStack(spacing: RCSpacing.s6) {
                    if hint == .checking { RCSpinner(size: 14) }
                    Text(verbatim: hint.words).rcTextStyle(RCType.ui).foregroundStyle(hint == .free ? RCColor.good : RCColor.textSoft)
                }
            }
            if case .taken(let other?) = hint { RCButton("Use \(other)", kind: .secondary) { typed = other } }
            RCButton("Save", size: .large, fills: true, isLoading: isSaving, loadingTitle: "Saving…", action: save).disabled(hint != .free)
        }
        .onAppear {
            if typed.isEmpty { typed = model.profile?.username ?? "" }
        }
        .task(id: name) { await check() }
    }

    private var name: String { UsernameHint.clean(typed) }

    private func check() async {
        problem = nil
        hint = UsernameHint.local(name, current: model.profile?.username)
        guard hint == .checking else { return }
        try? await Task.sleep(for: .milliseconds(300))
        if Task.isCancelled { return }
        do {
            let answer = try await model.checkUsername(name)
            if !Task.isCancelled { hint = UsernameHint(answer) }
        } catch {
            if !Task.isCancelled, error.code != .cancelled {
                hint = .rule
                problem = error.code == .rateLimited ? "Too many searches. Wait a minute, then try again."
                    : error.code == .offline ? "You are offline. Try again when you have a connection." : "Couldn't check that name. Try again."
            }
        }
    }

    private func save() {
        guard hint == .free, !isSaving else { return }
        isSaving = true
        Task {
            if let failure = await model.changeUsername(to: name) { problem = failure.words } else { done() }
            isSaving = false
        }
    }
}

enum UsernameHint: Equatable {
    case rule, invalid, checking, free, reserved, current
    case taken(try: String?)
    case cooldown(Date?)

    /// The server's rule: 3 to 20 letters, numbers or underscores, not an underscore first.
    static func isValid(_ name: String) -> Bool { name.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9_]{2,19}/) != nil }

    static func clean(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.hasPrefix("@") ? String(trimmed.dropFirst()) : trimmed
    }

    /// What is known without the server. `checking` when it has to be asked.
    static func local(_ name: String, current: String?) -> UsernameHint {
        if name == current { return .current }
        if name.count < 3 { return .rule }
        return isValid(name) ? .checking : .invalid
    }

    init(_ check: UsernameCheck) {
        if check.available {
            self = .free
        } else {
            self = switch check.reason {
            case .invalid: .invalid
            case .reserved: .reserved
            case .cooldown: .cooldown(check.nextChangeAt)
            case .taken, .unknown, nil: .taken(try: check.suggestion)
            }
        }
    }

    var words: String {
        switch self {
        case .rule, .invalid: "3–20 letters, numbers or underscores"
        case .checking: "Checking…"
        case .free: "Available"
        case .reserved: "Reserved"
        case .current: "That is your username now."
        case .taken(let other): other.map { "Taken. Try \($0)." } ?? "Taken"
        case .cooldown(let date): "You can change it again on \(AccountText.day(date))"
        }
    }

    var error: String? {
        switch self {
        case .invalid, .reserved, .taken, .cooldown: words
        case .rule, .checking, .free, .current: nil
        }
    }
}

extension View {
    /// For the keychain's suggestions.
    func passwordField(isNew: Bool) -> some View {
        #if os(iOS)
        textContentType(isNew ? .newPassword : .password)
        #else
        self
        #endif
    }
}
