import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// Sign in, sign up, codes and a new password (AU1 to AU5), as the app's first screen or in a cover above a public one.
struct AuthFlowScreen: View {
    let page: AuthFlowModel.Page
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.isGuestRoot) private var isRoot

    var body: some View {
        // The first screen of the app is the welcome page, unless a link already waits for somebody to sign in.
        let start = !isRoot || navigator.routeAfterSignIn != nil ? page : .welcome
        AuthFlowView(
            AuthFlowModel(start, home: isRoot ? .welcome : nil, gateway: AuthFeature.gateway(), clock: services.clock))
    }
}

struct AuthFlowView: View {
    @State private var model: AuthFlowModel
    @Environment(\.navigator) private var navigator
    @FocusState private var focus: AuthFlowModel.Field?

    init(_ model: @autoclosure @escaping () -> AuthFlowModel) { _model = State(initialValue: model()) }

    var body: some View {
        VStack(spacing: 0) {
            header
            ZStack {
                switch model.page {
                case .welcome: WelcomePage(model: model)
                case .signIn: form { SignInPage(model: model, focus: $focus) }
                case .signUp: form { SignUpPage(model: model, focus: $focus) }
                case .verifyEmail(let address): form { CodePage(model: model, address: address, isNewAccount: true) }
                case .deviceCode(let address): form { CodePage(model: model, address: address, isNewAccount: false) }
                case .resetEmail: form { ResetEmailPage(model: model, focus: $focus) }
                case .resetPassword(let address): form { ResetPasswordPage(model: model, address: address, focus: $focus) }
                case .resetDone: form { ResetDonePage(model: model) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .transition(.opacity)
            .id(model.page)
        }
        .rcAnimation(RCMotion.fade, value: model.page)
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.start() }
        .task(id: [model.lockedUntil, model.nextCodeAt]) { await model.countDown() }
        .onChange(of: navigator.routeAfterSignIn) { _, route in
            if route != nil, model.page == .welcome { model.show(.signIn) }
        }
        .onChange(of: model.page) {
            focus = nil
            AccessibilityNotification.ScreenChanged().post()
        }
        .onAppear { model.appeared() }
        .onDisappear { model.left() }
    }

    private var header: some View {
        HStack {
            RCBrandLockup()
            Spacer(minLength: RCSpacing.s8)
            if model.page != .welcome {
                RCIconButton(.close, label: "Close", kind: .ghost) { if !model.close() { navigator.dismiss() } }
                    .padding(.trailing, -RCSpacing.s12)
                    .accessibilityIdentifier("auth-close")
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .frame(height: RCSize.topBar)
        .background { RCColor.bg.ignoresSafeArea(edges: .top) }
    }

    /// A column that is never wider than comfortable reading, centred on a tablet.
    private func form(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s16) { content() }
                .frame(maxWidth: RCSize.readableMaxWidth, alignment: .leading)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.top, RCSpacing.s16)
                .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        // Room between the keyboard and the field above it.
        .safeAreaPadding(.bottom, RCSpacing.s24)
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        #endif
    }
}

// MARK: - Welcome

/// The first screen of somebody who is signed out: what the app does, one position, the two ways in, and what can be
/// seen without an account (ARCHITECTURE R24).
private struct WelcomePage: View {
    let model: AuthFlowModel
    @Environment(\.navigator) private var navigator
    @Environment(\.horizontalSizeClass) private var width
    @State private var size = CGSize.zero

    /// Move 19 of the example game of our own site (`apps/web/app/(marketing)/_landing/content.ts`).
    static let board = BoardModel(fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19")

    private var isWide: Bool { width == .regular && size.width > size.height }

    var body: some View {
        ScrollView {
            Group {
                if isWide {
                    HStack(alignment: .center, spacing: RCSpacing.s64) {
                        VStack(alignment: .leading, spacing: RCSpacing.s32) {
                            headline
                            buttons
                            lookAround
                        }
                        .frame(maxWidth: RCSize.readableMaxWidth)
                        example.frame(maxWidth: Self.wideBoard)
                    }
                    .padding(.horizontal, RCSpacing.s48)
                    .frame(minHeight: size.height)
                } else {
                    VStack(alignment: .leading, spacing: RCSpacing.s24) {
                        headline
                        example.frame(maxWidth: boardWidth).frame(maxWidth: .infinity)
                        lookAround
                    }
                    .frame(maxWidth: RCSize.readableMaxWidth)
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s16)
                }
            }
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !isWide {
                buttons
                    .frame(maxWidth: RCSize.readableMaxWidth)
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s12)
                    .frame(maxWidth: .infinity)
                    .background { RCColor.bg.ignoresSafeArea(edges: .bottom) }
                    .overlay(alignment: .top) { RCRule() }
            }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
    }

    private static let wideBoard: CGFloat = 520

    /// On a short phone the board gives way, so that its card is in the first look.
    private var boardWidth: CGFloat {
        size.height == 0 ? .infinity : min(RCSize.readableMaxWidth, max(220, size.height * (size.height < 640 ? 0.39 : 0.46)))
    }

    private var headline: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Stop Repeating").foregroundStyle(RCColor.text)
                Text("The Same Mistakes").foregroundStyle(RCColor.textMuted)
            }
            .rcTextStyle(RCType.title(screenHeight: RCScreen.height))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Text("Your games, analysed. Your recurring mistakes, turned into daily puzzles.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        }
    }

    private var example: some View {
        VStack(spacing: 0) {
            RCBoardPicture(
                Self.board, label: "An example game, move 19. White to move; Black’s bishop on f5 is undefended.")
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text("What did you miss on move 19?").rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                Text("The coach asks before it explains, then saves it as a puzzle.")
                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(RCSpacing.s12)
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    private var lookAround: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text("Look Around First").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            RCStack {
                RCSettingsRow("Legends", icon: .leader, note: "Famous positions from famous games") { navigator.push(.legends) }
                RCSettingsRow("Openings", icon: .openingLines, note: "Every opening with its ideas") { navigator.push(.openings) }
                RCSettingsRow("Tournaments", icon: .tournaments, note: "Arenas, live and coming up") { navigator.push(.tournaments()) }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
    }

    private var buttons: some View {
        RCButtonRow(spacing: RCSpacing.sheetGap) {
            RCButton("Create Account", size: .large, fills: true) { model.show(.signUp) }.accessibilityIdentifier("welcome-signup")
            RCButton("Sign In", kind: .secondary, size: .large, fills: true) { model.show(.signIn) }.accessibilityIdentifier("welcome-signin")
        }
    }
}

// MARK: - Sign in and sign up

private struct SignInPage: View {
    @Bindable var model: AuthFlowModel
    let focus: FocusState<AuthFlowModel.Field?>.Binding
    @Environment(\.navigator) private var navigator

    var body: some View {
        AuthTitle("Sign In", "Welcome back. Your games and Mistake Bank are where you left them.")
        if let route = navigator.routeAfterSignIn { ReturnNote(route: route) }
        LockNote(model: model)
        ProblemNote(model: model)
        ProviderButtons(model: model)
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            EmailField(model: model, focus: focus, submitLabel: .next, contentType: .username) { focus.wrappedValue = .password }
                .disabled(model.isLocked || model.isBusy)
            VStack(alignment: .leading, spacing: 0) {
                PasswordField("Password", model: model, focus: focus, isNew: false).disabled(model.isLocked || model.isBusy)
                HStack {
                    Spacer(minLength: 0)
                    // The way out of a locked form, so it stays open.
                    RCButton("Forgot Password?", kind: .text) { model.show(.resetEmail) }.padding(.trailing, -RCSpacing.s4)
                        .disabled(model.isBusy)
                        .accessibilityIdentifier("auth-forgot")
                }
            }
        }
        AuthButton("Sign In", busy: "Signing in…", model: model)
        AuthSwitch("No account yet?", "Create One") { model.show(.signUp) }.disabled(model.isBusy)
        SecuredNote()
    }
}

private struct SignUpPage: View {
    @Bindable var model: AuthFlowModel
    let focus: FocusState<AuthFlowModel.Field?>.Binding
    @Environment(\.navigator) private var navigator

    var body: some View {
        AuthTitle("Create Your Account", "It keeps your games, your plan and your progress together.")
        if let route = navigator.routeAfterSignIn { ReturnNote(route: route) }
        RCFeatureList(["Every Chess.com and Lichess game analysed", "Your recurring mistakes, found and ranked", "Daily puzzles built from your mistakes"])
        LockNote(model: model)
        ProblemNote(model: model)
        ProviderButtons(model: model, dividerTitle: "or with email")
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            EmailField(model: model, focus: focus, submitLabel: .next, contentType: .emailAddress) { focus.wrappedValue = .password }
            PasswordField("Password", model: model, focus: focus, isNew: true)
        }
        .disabled(model.isLocked || model.isBusy)
        AuthButton("Create Account", busy: "Creating account…", model: model)
        AuthSwitch("Already have an account?", "Sign In") { model.show(.signIn) }.disabled(model.isBusy)
        SecuredNote()
    }
}

// MARK: - Codes

private struct CodePage: View {
    @Bindable var model: AuthFlowModel
    let address: String
    let isNewAccount: Bool

    var body: some View {
        BoxedIcon(.mail)
        AuthTitle(
            isNewAccount ? "Check Your Email" : "Confirm This Device",
            isNewAccount
                ? "We sent a 6-digit code to \(address). It expires in 10 minutes."
                : "It’s the first sign-in on this device. We sent a 6-digit code to \(address).")
        LockNote(model: model)
        ProblemNote(model: model)
        RCField(error: model.message(for: .code)) {
            RCCodeField(code: $model.code) { _ in Task { await model.submit() } }
        }
        // It stays enabled while the code is checked, so that the keyboard does not leave and come back.
        .disabled(model.isLocked)
        .accessibilityIdentifier("auth-code")
        AuthButton("Verify", busy: "Verifying…", model: model)
        LinkPair {
            ResendButton(model: model)
        } second: {
            RCButton("Use a Different Email", kind: .text) { model.changeEmail() }.disabled(model.isBusy)
        }
    }
}

private struct ResendButton: View {
    let model: AuthFlowModel
    var title = "Resend Code"

    var body: some View {
        let left = model.secondsToNextCode
        if left > 0 {
            (Text("Code sent. Resend in ") + Text(verbatim: AuthFlowModel.clockText(left)).font(RCType.rating.font))
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                .frame(minHeight: RCSize.touchTarget)
                // On the edge of the text above, where a link has its words.
                .padding(.horizontal, RCSpacing.s4)
                .accessibilityAddTraits(.updatesFrequently)
        } else {
            RCButton(title, kind: .text, isLoading: model.work == .resend, loadingTitle: "Sending…") { Task { await model.resend() } }
                .disabled(model.isBusy && model.work != .resend)
        }
    }
}

// MARK: - A new password

private struct ResetEmailPage: View {
    @Bindable var model: AuthFlowModel
    let focus: FocusState<AuthFlowModel.Field?>.Binding

    var body: some View {
        BackToSignIn(model: model)
        AuthTitle("Reset Password", "Enter the email you signed up with. We’ll send a code.")
        LockNote(model: model)
        ProblemNote(model: model)
        EmailField(model: model, focus: focus, submitLabel: .send, contentType: .username) { Task { await model.submit() } }
            .disabled(model.isBusy || model.isLocked)
        AuthButton("Send Code", busy: "Sending code…", model: model)
    }
}

private struct ResetPasswordPage: View {
    @Bindable var model: AuthFlowModel
    let address: String
    let focus: FocusState<AuthFlowModel.Field?>.Binding

    var body: some View {
        BackToSignIn(model: model)
        AuthTitle("Choose a New Password", "Code sent to \(address).")
        LockNote(model: model)
        ProblemNote(model: model)
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            RCField("Code from the Email", error: model.message(for: .code)) {
                RCCodeField(code: $model.code) { _ in focus.wrappedValue = .password }
            }
            .accessibilityIdentifier("auth-code")
            PasswordField("New Password", model: model, focus: focus, isNew: true)
        }
        .disabled(model.isBusy || model.isLocked)
        AuthButton("Reset Password", busy: "Saving…", model: model)
        LinkPair {
            ResendButton(model: model, title: "Didn’t Get It? Send Again")
        } second: {
            RCButton("Use a Different Email", kind: .text) { model.changeEmail() }.disabled(model.isBusy)
        }
    }
}

private struct ResetDonePage: View {
    let model: AuthFlowModel

    var body: some View {
        RCTag("Password Changed", tone: .good, size: .tint, icon: .selected)
        AuthTitle("You’re All Set", "You’re signed in. Other devices have been signed out.")
        AuthButton("Continue", busy: "Opening…", model: model)
    }
}
