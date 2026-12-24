import Observation
import RCData
import RCDesign
import SwiftUI

/// The end of an account (`11` §8.5, App Store 5.1.1(v)): what goes, what stays with a store, a typed confirmation, and a
/// fresh proof that it is the person.
@MainActor @Observable
final class DeleteAccountModel {
    enum State: Equatable {
        case loading, unavailable
        case ready(DeletionPreview)
        /// The masked address the confirmation went to.
        case deleted(String)
    }

    private(set) var state = State.loading
    private(set) var isDeleting = false
    private(set) var problem: String?
    var typed = ""

    let stepUp: StepUp
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let askApple: @MainActor () async -> AppleConfirmation.Answer
    /// How long the last words stay before the sign-in screen comes.
    @ObservationIgnored private let farewell: Duration

    init(
        services: AppServices, security: any AccountSecurity, farewell: Duration = .seconds(2),
        askApple: @escaping @MainActor () async -> AppleConfirmation.Answer = { await AppleConfirmation().ask() }
    ) {
        self.services = services
        stepUp = StepUp(security: security)
        self.askApple = askApple
        self.farewell = farewell
    }

    func load() async {
        do {
            state = .ready(try await services.api.value(.deletionPreview()))
        } catch {
            if error.code != .cancelled { state = .unavailable }
        }
    }

    var preview: DeletionPreview? { if case .ready(let preview) = state { preview } else { nil } }
    /// The server deletes only for a typed username, so an account without one has to get one first.
    var needsUsername: Bool { preview?.username.isEmpty == true }
    var matches: Bool { !typed.isEmpty && typed == preview?.username }

    func delete() async {
        guard matches, let preview, !isDeleting else { return }
        isDeleting = true
        problem = nil
        defer { isDeleting = false }

        var appleCode: String?
        if stepUp.security.methods.usesApple {
            switch await askApple() {
            case .code(let code): appleCode = code
            case .cancelled:
                problem = StepUp.notDone
                return
            case .unavailable: break
            }
        }
        do {
            let answer = try await stepUp.run("delete your account") {
                try await services.api.value(.deleteAccount(confirm: preview.username, appleAuthorizationCode: appleCode))
            }
            state = .deleted(answer.emailMasked)
            try? await Task.sleep(for: farewell)
            await services.session.signOut()
        } catch SecurityFailure.cancelled {
            problem = StepUp.notDone
        } catch let error as APIError where error.code == .conflict || error.code == .validationFailed || error.reason == "confirm_mismatch" {
            // Something changed since the page was opened: a game began, or the name is another one.
            typed = ""
            await load()
        } catch let error as APIError where error.code == .offline {
            problem = "You are offline, so nothing was deleted. Try again when you have a connection."
        } catch let error as APIError where error.code == .rateLimited {
            problem = "Too many tries. Wait a while, then try again. Nothing was deleted."
        } catch {
            problem = "Something went wrong and nothing was deleted. Try again, or contact support."
        }
    }

    // MARK: - Words

    static func losses(_ preview: DeletionPreview) -> [String] {
        let games = preview.counts.games, mistakes = preview.counts.mistakes
        return [
            "\(ConnectedCard.number(games)) \(games == 1 ? "game" : "games") and their coach reviews",
            "\(ConnectedCard.number(mistakes)) \(mistakes == 1 ? "position" : "positions") in your Mistake Bank and your weakness profile",
            "Links to Chess.com and Lichess (your accounts there are untouched)",
        ]
    }

    /// What happens to a membership. The server cannot end one that a store bills.
    static func membership(_ membership: DeletionPreview.Membership) -> (title: String, text: String, store: MembershipManager?)? {
        switch membership.managedBy {
        case .appStore where membership.active || membership.inTrial:
            ("Your membership is billed by the App Store.", "Deleting your account does not cancel it. Cancel it there first.", .appStore)
        case .googlePlay where membership.active || membership.inTrial:
            ("Your membership is billed by Google Play.", "Deleting your account does not cancel it. Cancel it there first.", .googlePlay)
        default:
            if membership.inTrial {
                ("Your trial ends now", "and you won't be charged.", nil)
            } else if membership.active {
                (
                    "Your membership is active.",
                    "Deleting cancels it now. Paid in the last 15 days? Ask hello@playchess.tech for a refund first.", nil
                )
            } else {
                nil
            }
        }
    }

    static func blocker(_ blocker: DeletionPreview.Blocker) -> String {
        switch blocker {
        case .inGame: "Finish or resign your game first."
        case .lastAdmin: "You are the last admin. Make someone else an admin first."
        case .hostingTournament: "You host an upcoming tournament. Cancel it or hand it over first."
        case .unknown: "Your account can't be deleted right now. Contact support and we will do it."
        }
    }
}

struct DeleteAccountForm: View {
    @State private var model: DeleteAccountModel
    private let keep: @MainActor () -> Void
    private let download: @MainActor () -> Void
    private let chooseUsername: @MainActor () -> Void
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    init(
        services: AppServices, security: any AccountSecurity, keep: @escaping @MainActor () -> Void,
        download: @escaping @MainActor () -> Void, chooseUsername: @escaping @MainActor () -> Void
    ) {
        _model = State(initialValue: DeleteAccountModel(services: services, security: security))
        self.keep = keep
        self.download = download
        self.chooseUsername = chooseUsername
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            switch model.state {
            case .loading:
                title("Delete Your Account?")
                RCSkeletonGroup { VStack(alignment: .leading, spacing: RCSpacing.s12) { ForEach(0..<4, id: \.self) { _ in RCSkeleton(height: 20) } } }
            case .unavailable:
                title("Delete Your Account?")
                RCErrorState("Couldn't Load What Your Account Holds", message: "Nothing was deleted. Try again.", style: .card) { await model.load() }
            case .deleted(let email):
                title("Account Deleted")
                Text(
                    verbatim: email.isEmpty
                        ? "Your account is deleted. We have emailed you a confirmation. Backups clear within 30 days."
                        : "Your account is deleted. We have emailed a confirmation to \(email). Backups clear within 30 days."
                )
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            case .ready(let preview): form(preview)
            }
        }
        .task { await model.load() }
        .asksToConfirm(model.stepUp)
    }

    private func title(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func form(_ preview: DeletionPreview) -> some View {
        title("Delete Your Account?")
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: "This deletes \(model.needsUsername ? "your account" : preview.username) and everything in it:").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            ForEach(DeleteAccountModel.losses(preview), id: \.self) { line in
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                    Text(verbatim: "•").accessibilityHidden(true)
                    Text(verbatim: line)
                }
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
            }
        }
        if let membership = DeleteAccountModel.membership(preview.membership) {
            switch membership.store {
            // Google Play cannot be opened from here.
            case .googlePlay: RCBanner(membership.text, title: membership.title, kind: .warn)
            case .appStore: RCBanner(membership.text, title: membership.title, kind: .warn, action: ("Manage", { openMembership(.appStore) }))
            default: RCBanner(membership.text, title: membership.title, kind: .warn, action: ("Membership", { openMembership(nil) }))
            }
        }
        if !preview.blockers.isEmpty {
            ForEach(preview.blockers, id: \.self) { RCBanner(DeleteAccountModel.blocker($0), kind: .bad) }
        } else if model.needsUsername {
            RCBanner(
                "You type your username to confirm that you mean this account. Pick one, then come back here.", title: "Your account has no username yet.",
                kind: .info, action: ("Choose a Username", chooseUsername))
        } else {
            RCButton("Download Your Data First", kind: .text, action: download)
            RCField(
                "Type \(preview.username) to confirm",
                hint: model.typed.isEmpty ? "Case-sensitive, exactly as shown."
                    : model.matches ? "Matches. The button is now active." : "Doesn't match yet. It is case-sensitive."
            ) {
                RCTextField("", text: $model.typed, isLarge: true)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.asciiCapable)
                    #endif
                    .accessibilityIdentifier("delete-confirm")
            }
        }
        if let problem = model.problem { RCBanner(problem, kind: .bad) }
        VStack(spacing: RCSpacing.sheetGap) {
            if preview.blockers.isEmpty, !model.needsUsername {
                RCButton(
                    model.problem == nil ? "Delete Account" : "Try Again", kind: .danger, size: .large, fills: true,
                    isLoading: model.isDeleting, loadingTitle: "Deleting…"
                ) { Task { await model.delete() } }
                .disabled(!model.matches)
                .accessibilityIdentifier("delete-final")
            }
            RCButton("Keep My Account", kind: .secondary, size: .large, fills: true, action: keep).disabled(model.isDeleting)
        }
    }

    private func openMembership(_ store: MembershipManager?) {
        keep()
        if store == .appStore, let url = URL(string: "https://apps.apple.com/account/subscriptions") {
            navigator.openSystemURL(url)
        } else {
            navigator.push(.membership)
        }
    }
}
