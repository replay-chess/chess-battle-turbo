import RCData
import RCDesign
import SwiftUI

/// `.settings(.account)` (`11` §8): sign-in, identity, privacy, the person's data and the end of the account.
struct AccountSettings: View {
    @Environment(\.services) private var services
    @State private var model: AccountModel?

    var body: some View {
        ZStack {
            if let model { AccountPage(model: model) } else { Color.clear }
        }
        .settingsTitle(SettingsSection.account.pageTitle)
        .onAppear { if model == nil { model = AccountModel(services: services) } }
    }
}

private struct AccountPage: View {
    @Bindable var model: AccountModel
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var sheet: Sheet?
    @State private var isDeleting = false
    /// Two sheets cannot be open at the same time: the second one waits until the first is gone.
    @State private var renamesNext = false

    private enum Sheet: Equatable {
        case email, password, username

        var title: String {
            switch self {
            case .email: "Email"
            case .password: "Password"
            case .username: "Username"
            }
        }
    }

    var body: some View {
        SettingsPage {
            signIn
            identity
            privacy
            data
        }
        .refreshable { await model.load() }
        .task {
            model.say = { text, isGood in toasts?.show(text, kind: isGood ? .success : .error) }
            await model.load()
        }
        .task(id: isActive && model.isPreparing) { if isActive { await model.followExport() } }
        .showsPreferencesSync()
        .asksToConfirm(model.stepUp, isOn: sheet == nil)
        .rcSheet(item: $sheet, title: sheet?.title) { sheet in
            switch sheet {
            case .email:
                EmailSheet(model: model) {
                    self.sheet = nil
                    Task { await model.emailChanged() }
                }
            case .password:
                PasswordSheet(model: model) {
                    self.sheet = nil
                    model.passwordSaved()
                }
            case .username: UsernameSheet(model: model) { self.sheet = nil }
            }
        }
        .rcSheet(
            isPresented: $isDeleting, title: textSize.isAccessibilitySize ? "Delete" : "Can't be undone", height: .large,
            onClosed: {
                if renamesNext { sheet = .username }
                renamesNext = false
            }
        ) {
            DeleteAccountForm(services: services, security: model.security) { isDeleting = false } download: {
                isDeleting = false
                Task { await model.canRequestExport ? model.requestExport() : model.load() }
            } chooseUsername: {
                renamesNext = true
                isDeleting = false
            }
        }
        #if os(iOS)
        .sheet(item: $model.file, onDismiss: model.removeFile) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
        #endif
    }

    private var signIn: some View {
        SettingsGroup("Sign-in") {
            SettingsRow("Email", note: model.email.map(SettingsSummary.masked) ?? "") { change("Change", .email) }
            SettingsRow("Password", note: AccountText.password(model.methods)) {
                change(model.methods.hasPassword ? "Change Password" : "Set a Password", .password)
            }
            ForEach(model.methods.providers) { provider in
                SettingsRow(provider.name, note: "Signed in with \(SettingsSummary.masked(email: provider.email))") {
                    RCTag("Connected", tone: .good)
                }
            }
        }
    }

    private var identity: some View {
        SettingsGroup("Identity") {
            if model.failed {
                RCErrorState("Couldn't Load Your Profile", message: "Check your connection and try again.", style: .card) { await model.load() }
            } else if let profile = model.profile {
                SettingsRow("Username", note: AccountText.username(profile.username)) { change(profile.username == nil ? "Choose" : "Change", .username) }
                SettingsRow("Display name and photo", note: profile.displayName) {
                    RCButton("Edit Profile", kind: .secondary, size: .small) { navigator.push(.profileEdit) }
                }
                SettingsChoice(
                    "Who can see your games", note: "Private keeps your name and rating visible", options: [ProfileVisibility.public, .private],
                    selection: Binding { profile.visibility } set: { new in Task { await model.setVisibility(new) } }
                ) { $0 == .private ? "Only Me" : "Everyone" }
                .disabled(model.isChangingVisibility)
            } else {
                RCSkeletonGroup { VStack(spacing: RCSpacing.s12) { ForEach(0..<3, id: \.self) { _ in RCSkeleton(height: 40) } } }
                    .padding(.vertical, RCSpacing.s12)
            }
        }
    }

    private var privacy: some View {
        let prefs = services.prefs
        return SettingsGroup("Privacy") {
            SettingsSwitch(
                "Usage statistics", note: "PostHog: which screens are used, so we fix the right things. Without your games or messages.",
                isOn: Binding { prefs.device.consent?.analytics == true } set: { isOn in
                    prefs.updateDevice { $0.consent = .init(analytics: isOn, replay: false, decidedAt: services.clock.now) }
                })
            SettingsSwitch(
                "AI coach", note: "The coach may send your questions and game facts to OpenRouter, which passes them to an AI model.",
                isOn: Binding { prefs.value.ai.permission == .allowed } set: { isOn in
                    prefs.update { $0.ai.permission = isOn ? .allowed : .declined }
                })
            SettingsLinkRow("Privacy Policy") { navigator.push(.legal(.privacy)) }
        }
    }

    private var data: some View {
        SettingsGroup("Your data") {
            VStack(alignment: .leading, spacing: 0) {
                SettingsRow("Download your data", note: model.exportNote) {
                    if model.export?.status == .ready {
                        RCButton("Download", icon: .download, kind: .secondary, size: .small, isLoading: model.isDownloading, loadingTitle: "Downloading…") {
                            Task { await model.download() }
                        }
                    } else {
                        RCButton(
                            "Request Export", kind: .secondary, size: .small, isLoading: model.isRequesting || model.isPreparing,
                            loadingTitle: "Preparing…"
                        ) { Task { await model.requestExport() } }
                        .disabled(!model.canRequestExport && !model.isPreparing)
                    }
                }
                if let problem = model.exportProblem {
                    Text(verbatim: problem).rcTextStyle(RCType.ui).foregroundStyle(RCColor.bad).padding(.bottom, RCSpacing.s12)
                }
            }
            SettingsRow("Delete account", note: "Removes your games, Mistake Bank and linked accounts", isDanger: true) {
                RCButton("Delete Account", icon: .remove, kind: .dangerOutline, size: .small) { isDeleting = true }
            }
        }
    }

    private func change(_ title: String, _ target: Sheet) -> some View {
        RCButton(title, kind: .secondary, size: .small) { sheet = target }.accessibilityLabel("\(title), \(target.title)")
    }
}

/// A row that opens another page.
struct SettingsLinkRow: View {
    private let title: String
    private let action: @MainActor () -> Void

    init(_ title: String, action: @escaping @MainActor () -> Void) {
        self.title = title
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s12) {
                Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).frame(maxWidth: .infinity, alignment: .leading)
                RCIcon.rowChevron.scaled(size: 14).foregroundStyle(RCColor.textSoft)
            }
            .frame(minHeight: RCSize.rowSettings)
            .contentShape(.rect)
        }
        .buttonStyle(.rcCard)
    }
}

#if os(iOS)
/// The system's share sheet for a file.
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
