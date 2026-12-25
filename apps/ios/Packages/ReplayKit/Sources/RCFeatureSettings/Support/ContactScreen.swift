import RCData
import RCDesign
import SwiftUI

/// `.contact`: a message with the person's name and address filled in. Without an account: our address.
struct ContactScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var form = ContactForm()
    @State private var isSending = false
    @State private var problem: String?
    @State private var showsMissing = false
    @State private var sent: ContactSent?
    /// One key for one message: a second tap after a lost answer does not send it twice.
    @State private var key = String.idempotencyKey()

    var body: some View {
        SettingsPage(spacing: RCSpacing.s16) {
            Text(verbatim: "Contact").rcTextStyle(RCType.title(screenHeight: RCScreen.height)).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: "Questions about your games, billing or the coach. We reply within one working day.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            facts
            if let sent {
                thanks(sent)
            } else if services.session.me != nil {
                RCCard { fields }
            } else {
                Text(verbatim: "Write to us from any mail app. Signed-in players can also send a message from this page.")
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                RCButton("Write an Email", icon: .mail, size: .large, fills: true) { navigator.openSystemURL(SupportAddress.url()) }
            }
        }
        .topBarTitle("Contact")
        .onAppear {
            guard let user = services.session.me?.user else { return }
            if form.name.isEmpty { form.name = user.name }
            if form.email.isEmpty { form.email = user.email }
        }
        .onChange(of: form) { key = .idempotencyKey() }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 0) {
            fact("Email") { SupportMailLink() }
            if services.session.me != nil { fact("Billing") { link("Membership") { navigator.push(.membership) } } }
            fact("Answers") { link("Help") { navigator.push(.help) } }
        }
    }

    private func fact(_ name: String, @ViewBuilder value: () -> some View) -> some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        return layout {
            Text(verbatim: name).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).frame(minWidth: 72, alignment: .leading)
            value()
        }
        .accessibilityElement(children: .contain)
    }

    private func link(_ title: String, action: @escaping @MainActor () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: title).rcTextStyle(RCType.body).underline().foregroundStyle(RCColor.text).frame(minHeight: RCSize.touchTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: "Send a Message").rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            RCField("Name", error: showsMissing && form.trimmedName.isEmpty ? "Enter your name." : nil) {
                RCTextField("", text: $form.name)
                    #if os(iOS)
                    .textContentType(.name)
                    #endif
            }
            RCField("Email", error: showsMissing && !AccountText.looksLikeEmail(form.trimmedEmail) ? "Enter an email address like name@example.com." : nil) {
                RCTextField("", text: $form.email).autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).textContentType(.emailAddress)
                    #endif
            }
            RCField("Topic") { RCSelect(ContactTopic.allCases, selection: $form.topic) { $0.title } }
            RCField("Message", error: showsMissing && !form.hasMessage ? "Write at least 10 characters." : nil) {
                RCTextArea("What happened, and where?", text: $form.message, limit: ContactForm.messageLimit)
            }
            if form.topic == .bug {
                RCCheckbox("Include app and device", note: DeviceFacts.line(services.config), isOn: $form.addsDevice)
            }
            if let problem { RCBanner(problem, kind: .bad) }
            RCButton("Send Message", size: .large, fills: true, isLoading: isSending, loadingTitle: "Sending…", action: send)
        }
    }

    private func thanks(_ sent: ContactSent) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCBanner(
                "We reply within one working day to \(form.trimmedEmail). Your reference is \(sent.reference).", title: "Message sent.", kind: .good)
            RCButton("Send Another", kind: .secondary) {
                form.message = ""
                showsMissing = false
                self.sent = nil
            }
        }
    }

    private func send() {
        guard form.isComplete else {
            showsMissing = true
            return
        }
        guard !isSending else { return }
        Task { await submit() }
    }

    private func submit() async {
        isSending = true
        problem = nil
        defer { isSending = false }
        do {
            sent = try await services.api.value(.contact(form.message(about: DeviceFacts.line(services.config)), key: key))
        } catch {
            switch error.code {
            case .cancelled: break
            case .rateLimited:
                problem = "You've sent a few messages already. We'll get back to you; if it's urgent email \(SupportAddress.mail)."
            case .validationFailed: problem = error.fields.values.first ?? "Check the form and try again."
            default: problem = "Your message didn't send. Check your connection and try again; nothing was lost."
            }
        }
    }
}

struct ContactForm: Equatable {
    static let messageLimit = 5000

    var name = ""
    var email = ""
    var topic = ContactTopic.other
    var message = ""
    /// Only for a bug.
    var addsDevice = true

    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var trimmedEmail: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
    var hasMessage: Bool { message.trimmingCharacters(in: .whitespacesAndNewlines).count >= 10 }
    var isComplete: Bool { !trimmedName.isEmpty && AccountText.looksLikeEmail(trimmedEmail) && hasMessage }

    func message(about device: String) -> ContactMessage {
        let words = message.trimmingCharacters(in: .whitespacesAndNewlines)
        let facts = topic == .bug && addsDevice ? "\n\n\(device)" : ""
        return ContactMessage(
            name: String(trimmedName.prefix(120)), email: trimmedEmail, topic: topic,
            message: words.prefix(Self.messageLimit - facts.count) + facts, context: .init(path: "/app/contact"))
    }
}

/// "ReplayChess 1.0 (12), iOS 26.2, iPhone18,1"
enum DeviceFacts {
    static func line(_ config: AppConfig) -> String {
        let system = ProcessInfo.processInfo.operatingSystemVersion
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? hardware
        return "ReplayChess \(config.version) (\(config.build)), iOS \(system.majorVersion).\(system.minorVersion), \(model)"
    }

    private static var hardware: String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { bytes in String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self) }
    }
}

extension ContactTopic {
    var title: String {
        switch self {
        case .billing: "Billing and membership"
        case .importing: "Importing games"
        case .coach: "The coach"
        case .bug: "A bug"
        case .other: "Something else"
        }
    }
}
