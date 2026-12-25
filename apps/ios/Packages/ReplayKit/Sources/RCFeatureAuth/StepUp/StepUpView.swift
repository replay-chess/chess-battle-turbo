import RCData
import RCDesign
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// "Confirm It’s You" (AU6): the sheet's content.
struct StepUpView: View {
    @State private var model: StepUpModel
    private let done: @MainActor (StepUpAnswer) -> Void

    init(_ model: @autoclosure @escaping () -> StepUpModel, done: @escaping @MainActor (StepUpAnswer) -> Void) {
        _model = State(initialValue: model())
        self.done = done
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                Text("Confirm It’s You").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: model.lead).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            switch model.state {
            case .loading, .confirmed:
                RCSpinner(size: RCSize.iconTab).frame(maxWidth: .infinity, minHeight: RCSize.codeBox)
            case .failed(let message):
                RCBanner(message, kind: .bad)
                RCButton("Try Again", size: .large, fills: true) { Task { await model.start() } }
            case .unavailable:
                RCBanner("This account has no way to confirm it here. Sign out and sign in again, then try once more.", kind: .warn)
                RCButton("Close", kind: .secondary, size: .large, fills: true) { done(.unavailable) }
            case .choosing: choices
            case .asking(let method): question(method)
            }
        }
        .padding(.bottom, RCSpacing.s8)
        .task { await model.start() }
        .onChange(of: model.state) { if model.state == .confirmed { done(.confirmed) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("step-up")
    }

    @ViewBuilder private func question(_ method: StepUpMethod) -> some View {
        Group {
            switch method {
            case .emailCode, .phoneCode, .authenticator:
                RCField(error: model.problem) { RCCodeField(code: $model.answer) { _ in Task { await model.confirm() } } }
            case .password, .backupCode:
                RCField(method == .password ? "Password" : "Backup Code", error: model.problem) {
                    RCTextField("", text: $model.answer, isSecret: method == .password, isLarge: true)
                        .inputKind(.password)
                        .submitLabel(.go)
                        .onSubmit { Task { await model.confirm() } }
                }
            }
        }
        // It stays enabled while the code is checked: a disabled field loses the keyboard. The model takes one answer at a time.
        .id(method)
        if let note = model.note, model.problem == nil {
            Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.good)
        }
        RCButton("Confirm", size: .large, fills: true, isLoading: model.isBusy, loadingTitle: "Checking…") { Task { await model.confirm() } }
            .disabled(model.answer.isEmpty)
            .accessibilityIdentifier("step-up-confirm")
        if method.sendsCode || model.methods.count > 1 {
            LinkPair {
                if method.sendsCode {
                    RCButton("Send a New Code", kind: .text, isLoading: model.isSending, loadingTitle: "Sending…") { Task { await model.sendAgain() } }
                }
            } second: {
                if model.methods.count > 1 { RCButton("Use Another Method", kind: .text) { model.showChoices() } }
            }
        }
    }

    private var choices: some View {
        RCStack {
            ForEach(model.methods, id: \.self) { method in
                RCSettingsRow(method.title, icon: method.picture) { Task { await model.choose(method) } }
            }
        }
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }
}

extension StepUpMethod {
    fileprivate var picture: RCIcon {
        switch self {
        case .emailCode: .mail
        case .phoneCode: .settingsConnections
        case .password, .authenticator, .backupCode: .security
        }
    }
}

/// Shows the sheet above everything, whichever sheet or cover is open: with UIKit, because a SwiftUI view can only present
/// from the level it stands on.
@MainActor
final class StepUpSheet: StepUpProviding {
    private var isAsking = false

    func confirm(to purpose: String) async -> StepUpAnswer {
        #if os(iOS)
        guard !isAsking, let below = Self.topController else { return .unavailable }
        isAsking = true
        defer { isAsking = false }
        return await withCheckedContinuation { answer in
            let host = StepUpHost(rootView: AnyView(EmptyView()))
            host.rootView = AnyView(
                StepUpStage(purpose: purpose) { [weak host] result in
                    guard let host, host.onGone != nil else { return }
                    host.onGone = nil
                    host.dismiss(animated: false) { answer.resume(returning: result) }
                })
            host.onGone = { answer.resume(returning: .cancelled) }
            host.view.backgroundColor = .clear
            host.modalPresentationStyle = .overFullScreen
            host.overrideUserInterfaceStyle = below.traitCollection.userInterfaceStyle
            below.present(host, animated: false)
        }
        #else
        return .unavailable
        #endif
    }

    #if os(iOS)
    private static var topController: UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = (scene?.keyWindow ?? scene?.windows.first)?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }
    #endif
}

#if os(iOS)
/// The screen below can go, and takes the question with it. Whoever asked must still get an answer.
private final class StepUpHost: UIHostingController<AnyView> {
    var onGone: (@MainActor () -> Void)?

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        Task {
            guard presentingViewController == nil, let gone = onGone else { return }
            onGone = nil
            gone()
        }
    }
}
#endif

/// An empty screen that opens the sheet as soon as it is there.
struct StepUpStage: View {
    let purpose: String
    let done: @MainActor (StepUpAnswer) -> Void
    @State private var isOpen = false
    @State private var answer = StepUpAnswer.cancelled

    var body: some View {
        Color.clear
            .rcSheet(isPresented: $isOpen, onClosed: { done(answer) }) {
                StepUpView(StepUpModel(purpose: purpose, gateway: AuthFeature.gateway())) { result in
                    answer = result
                    isOpen = false
                }
            }
            .onAppear { isOpen = true }
    }
}
