import RCData
import RCDesign
import SwiftUI

/// The head of a sign-in page: a serif title and one sentence.
struct AuthTitle: View {
    private let title: String
    private let lead: String

    init(_ title: String, _ lead: String) {
        self.title = title
        self.lead = lead
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: title).rcTextStyle(RCType.emptyPage).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            Text(verbatim: lead).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// An icon in a box of 48, above a title.
struct BoxedIcon: View {
    private let icon: RCIcon
    init(_ icon: RCIcon) { self.icon = icon }

    var body: some View {
        icon.view(size: RCSize.iconTab).foregroundStyle(RCColor.text)
            .frame(width: RCSize.buttonLarge, height: RCSize.buttonLarge)
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            .accessibilityHidden(true)
    }
}

/// Two buttons beside each other, or below each other when their words need the room.
struct PairOfButtons<Buttons: View>: View {
    @ViewBuilder let buttons: () -> Buttons
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: RCSpacing.sheetGap)) : AnyLayout(HStackLayout(spacing: RCSpacing.sheetGap))
        layout { buttons() }
    }
}

/// Two links at the ends of a line, or below each other.
struct LinkPair<First: View, Second: View>: View {
    @ViewBuilder let first: () -> First
    @ViewBuilder let second: () -> Second

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: RCSpacing.s16) {
                first().fixedSize()
                Spacer(minLength: 0)
                second().fixedSize()
            }
            VStack(alignment: .leading, spacing: 0) {
                first()
                second()
            }
        }
        .padding(.horizontal, -RCSpacing.s4)
    }
}

/// "Sign in to open Mistake Bank. You’ll come back to it after."
struct ReturnNote: View {
    let route: AppRoute

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
            RCIcon.forward.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
            (Text("Sign in to open ") + Text(verbatim: route.traits.title).font(RCType.button.font).foregroundStyle(RCColor.text)
                + Text(". You’ll come back to it after."))
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(RCSpacing.s12)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
    }
}

/// What went wrong with the whole form.
struct ProblemNote: View {
    let model: AuthFlowModel

    var body: some View {
        ZStack {
            if let message = model.message(for: nil) { RCBanner(message, kind: .bad).accessibilityIdentifier("auth-problem") }
        }
        .onChange(of: model.message(for: nil)) { _, message in
            if let message { AccessibilityNotification.Announcement(message).post() }
        }
    }
}

/// Too many tries: the time until the next one counts.
struct LockNote: View {
    let model: AuthFlowModel

    var body: some View {
        let left = model.secondsLocked
        if left > 0 {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
                RCIcon.timeLeft.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.warn)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                (Text("Too many attempts. Try again in ")
                    + Text(verbatim: AuthFlowModel.clockText(left)).font(RCType.move.font)
                    + Text(model.page == .signIn ? ", or reset your password." : "."))
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(RCSpacing.s12)
            .background(RCColor.warnBackground, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.warnBorder, lineWidth: RCStroke.hairline) }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("auth-locked")
        }
    }
}

/// The terms, then Google and Apple as this instance offers them, then the line that leads to the form. An unknown person who
/// continues with Google gets a new account, so the terms stand above the buttons on both pages (ARCHITECTURE R30).
struct ProviderButtons: View {
    let model: AuthFlowModel
    var dividerTitle = "or"

    var body: some View {
        TermsLine()
        if let providers = model.providers, !providers.isEmpty {
            VStack(spacing: RCSpacing.sheetGap) {
                ForEach(providers, id: \.self) { provider in
                    ProviderButton(provider: provider, isLoading: model.work == .provider(provider)) {
                        Task { await model.signIn(with: provider) }
                    }
                    .disabled(model.isBusy && model.work != .provider(provider))
                }
            }
            HStack(spacing: RCSpacing.s12) {
                RCRule()
                Text(verbatim: dividerTitle).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).fixedSize()
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                RCRule()
            }
            .accessibilityHidden(true)
        }
    }
}

/// "By continuing you accept the Terms and the Privacy Policy." The links open the pages inside the app (R28, R30).
struct TermsLine: View {
    var opening = "By continuing you accept "
    @Environment(\.navigator) private var navigator

    var body: some View {
        Text(words)
            .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            .tint(RCColor.text)
            .environment(
                \.openURL,
                OpenURLAction { url in
                    if let page = LegalPage(rawValue: url.lastPathComponent) { navigator.present(.legal(page)) }
                    return .handled
                })
            .fixedSize(horizontal: false, vertical: true)
    }

    private var words: AttributedString {
        func link(_ title: String, _ page: LegalPage) -> AttributedString {
            var link = AttributedString(title)
            link.link = URL(string: "legal://page/\(page.rawValue)")
            link.underlineStyle = .single
            return link
        }
        return AttributedString(opening) + link("the Terms", .terms) + " and " + link("the Privacy Policy", .privacy) + "."
    }
}

struct EmailField: View {
    @Bindable var model: AuthFlowModel
    let focus: FocusState<AuthFlowModel.Field?>.Binding
    let submitLabel: SubmitLabel
    let contentType: InputKind
    let onSubmit: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RCField("Email", error: model.message(for: .email)) {
                RCTextField("you@example.com", text: $model.email, isLarge: true)
                    .focused(focus, equals: .email)
                    .autocorrectionDisabled()
                    .submitLabel(submitLabel)
                    .onSubmit(onSubmit)
                    .inputKind(contentType)
                    .accessibilityIdentifier("auth-email")
            }
            ProblemLink(model: model, field: .email)
        }
    }
}

struct PasswordField: View {
    private let title: String
    @Bindable private var model: AuthFlowModel
    private let focus: FocusState<AuthFlowModel.Field?>.Binding
    private let isNew: Bool

    init(_ title: String, model: AuthFlowModel, focus: FocusState<AuthFlowModel.Field?>.Binding, isNew: Bool) {
        self.title = title
        self.model = model
        self.focus = focus
        self.isNew = isNew
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RCField(title, hint: isNew ? "8 or more characters." : nil, error: model.message(for: .password)) {
                RCTextField(isNew ? "Choose a password" : "Your password", text: $model.password, isSecret: true, isLarge: true)
                    .focused(focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit { Task { await model.submit() } }
                    .inputKind(isNew ? .newPassword : .password)
                    .accessibilityIdentifier("auth-password")
            }
            if !isNew { ProblemLink(model: model, field: .password) }
        }
    }
}

/// What helps after a wrong entry: "Create an Account", "Reset Password".
private struct ProblemLink: View {
    let model: AuthFlowModel
    let field: AuthFlowModel.Field

    var body: some View {
        // The page has "Forgot Password?" already.
        if let problem = model.problem, problem.field == field, field != .password, let link = problem.link {
            RCButton(link.title, kind: .text) { model.show(link.page) }.padding(.leading, -RCSpacing.s4)
        }
    }
}

enum InputKind { case username, emailAddress, password, newPassword, name }

extension View {
    /// The keyboard and what the phone may fill in.
    @ViewBuilder func inputKind(_ kind: InputKind) -> some View {
        #if os(iOS)
        switch kind {
        case .username: keyboardType(.emailAddress).textContentType(.username).textInputAutocapitalization(.never)
        case .emailAddress: keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never)
        case .name: keyboardType(.asciiCapable).textInputAutocapitalization(.never)
        case .password: textContentType(.password).textInputAutocapitalization(.never).autocorrectionDisabled()
        case .newPassword: textContentType(.newPassword).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
        #else
        self
        #endif
    }
}

/// The page's main button.
struct AuthButton: View {
    private let title: String
    private let busy: String
    private let model: AuthFlowModel

    init(_ title: String, busy: String, model: AuthFlowModel) {
        self.title = title
        self.busy = busy
        self.model = model
    }

    var body: some View {
        RCButton(title, size: .large, fills: true, isLoading: model.work == .form || model.isDone, loadingTitle: busy) {
            Task { await model.submit() }
        }
        .disabled(model.isLocked || (model.isBusy && model.work != .form && !model.isDone))
        .accessibilityIdentifier("auth-submit")
    }
}

/// "No account yet? Create One"
struct AuthSwitch: View {
    private let question: String
    private let title: String
    private let action: @MainActor () -> Void

    init(_ question: String, _ title: String, action: @escaping @MainActor () -> Void) {
        self.question = question
        self.title = title
        self.action = action
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: RCSpacing.s4) { parts }.fixedSize()
            VStack(spacing: 0) { parts }
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var parts: some View {
        Text(verbatim: question).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
        RCButton(title, kind: .text, action: action)
    }
}

struct SecuredNote: View {
    var body: some View {
        HStack(spacing: RCSpacing.s6) {
            RCIcon.security.scaled(size: 14)
            Text("Sign-in secured by Clerk").rcTextStyle(RCType.caption)
        }
        .foregroundStyle(RCColor.textSoft)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

struct BackToSignIn: View {
    let model: AuthFlowModel

    var body: some View {
        Button { model.show(.signIn) } label: {
            HStack(spacing: RCSpacing.s6) {
                RCIcon.back.scaled(size: 14)
                Text("Back to Sign In").rcTextStyle(RCType.overline)
            }
            .foregroundStyle(RCColor.textSoft)
            .frame(minHeight: RCSize.touchTarget, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(model.isBusy)
        .padding(.top, -RCSpacing.s12)
        .padding(.bottom, -RCSpacing.s12)
    }
}
