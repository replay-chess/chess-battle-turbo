import RCData
import RCDesign
import SwiftUI

struct MembershipScreen: View {
    @Environment(\.services) private var services
    var body: some View { MembershipPage(MembershipModel(services)) }
}

/// The plan, who bills it, and what can be done about it.
struct MembershipPage: View {
    @State private var model: MembershipModel
    @State private var showsStore = false
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ model: @autoclosure @escaping () -> MembershipModel) { _model = State(initialValue: model()) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.cardGap) {
                switch model.state {
                case .loading: loading
                case .failed(let message):
                    RCErrorState("Couldn’t Load Your Membership", message: message, style: .card) { await model.load() }
                case .shown: if let copy = model.copy { page(copy) }
                }
            }
            .frame(maxWidth: RCSize.readableMaxWidth, alignment: .leading)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s16)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await model.refresh() }
        .task { await model.load() }
        // A purchase, a payment, a change on another device.
        .onChange(of: model.entitlement) { Task { await model.load() } }
        .storeSubscriptions(isPresented: $showsStore) { await model.load() }
        .rcSheet(item: $model.cancelling, title: model.sheetTitle) { cancel in CancelSheet(model: cancel) { model.cancelling = nil } }
        .onChange(of: model.notice) { _, notice in
            guard let notice else { return }
            toasts?.show(notice.text, kind: notice.isGood ? .success : .error)
            model.notice = nil
        }
    }

    private var loading: some View {
        RCSkeletonGroup {
            VStack(spacing: RCSpacing.cardGap) {
                RCSkeleton(height: 210)
                RCSkeleton(height: 170)
            }
        }
        .accessibilityLabel("Loading your membership")
    }

    @ViewBuilder private func page(_ copy: MembershipCopy) -> some View {
        if model.purchases.hasUnsentPurchase {
            RCBanner(
                "Your payment went through. We’re activating your membership.", kind: .warn,
                action: ("Check Again", { Task { await model.checkAgain() } }))
        }
        planCard(copy)
        RCCard(copy.isMember ? "Included in your membership" : "A membership includes") { RCFeatureList(MembershipBenefits.short) }
        if model.purchases.isOpen { storeRows(copy) }
        if let email = model.email {
            Text(verbatim: "Signed in as \(email)").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
    }

    private func planCard(_ copy: MembershipCopy) -> some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top) {
                        overline.fixedSize()
                        Spacer(minLength: RCSpacing.s12)
                        tag(copy)
                    }
                    VStack(alignment: .leading, spacing: RCSpacing.s8) {
                        overline
                        tag(copy)
                    }
                }
                HStack(alignment: .top, spacing: RCSpacing.s12) {
                    VStack(alignment: .leading, spacing: RCSpacing.s6) {
                        Text(verbatim: copy.title).rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text)
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("membership-title")
                        if let line = copy.line { Text(verbatim: line).rcTextStyle(RCType.body).foregroundStyle(RCColor.text) }
                        if let note = copy.note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if copy.hasEnded, !textSize.isAccessibilitySize {
                        RCArt.membershipEnded.image.resizable().scaledToFit().frame(width: 88, height: 88).accessibilityHidden(true)
                    }
                }
                if let strip = copy.strip {
                    VStack(alignment: .leading, spacing: RCSpacing.s6) {
                        RCProgressBar(Double(strip.day) / Double(max(1, strip.of)), label: "Day \(strip.day) of \(strip.of)")
                        Text(verbatim: strip.text).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                    }
                }
                if let problem = copy.problem { RCBanner(problem, kind: .bad) }
                if copy.main != nil || copy.other != nil {
                    let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s4)) : AnyLayout(RCFlow(spacing: RCSpacing.s12, rowSpacing: RCSpacing.s4))
                    row {
                        if let main = copy.main {
                            RCButton(
                                main.title, trailingIcon: main == .manageInStore ? .externalLink : nil, kind: main == .support ? .secondary : .primary,
                                fills: textSize.isAccessibilitySize, isLoading: model.running == main
                            ) { tap(main) }
                                .disabled(model.running != nil && model.running != main)
                                .accessibilityIdentifier("membership-main")
                        }
                        if let other = copy.other {
                            RCButton(other.title, kind: .text) { tap(other) }
                                // The words stand on the edge of the card's text, not the button's target.
                                .padding(.leading, copy.main == nil ? -RCSpacing.s4 : 0)
                                .disabled(model.running != nil)
                                .accessibilityIdentifier("membership-other")
                        }
                    }
                }
                if let biller = copy.biller {
                    Text(verbatim: biller).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("membership-plan")
    }

    private var overline: some View { Text("Your plan").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft) }
    private func tag(_ copy: MembershipCopy) -> some View { RCTag(copy.tag, tone: copy.tone, size: .medium) }

    private func storeRows(_ copy: MembershipCopy) -> some View {
        RCRowGroup("App Store") {
            RCSettingsRow("Restore Purchases", icon: .retry, value: model.purchases.activity == .restoring ? "Restoring…" : nil, end: .none) {
                Task { await model.restore() }
            }
            .disabled(model.purchases.activity != .none)
            .accessibilityIdentifier("membership-restore")
            if model.view?.managedBy == .appStore {
                RCSettingsRow("Request a Refund", icon: .help, note: "Apple decides about refunds", end: .external) {
                    navigator.openSystemURL(URL(string: "https://reportaproblem.apple.com")!)
                }
            }
            RCSettingsRow("Terms", icon: .info) { navigator.push(.legal(.terms)) }
            RCSettingsRow("Privacy", icon: .security) { navigator.push(.legal(.privacy)) }
        }
    }

    private func tap(_ action: MembershipCopy.Action) {
        switch action {
        case .seePlans: navigator.showPaywall(model.entitlement?.paywallReason ?? .trialAvailable)
        case .renew: navigator.showPaywall(model.entitlement?.paywallReason ?? .expired)
        case .manageInStore: showsStore = true
        case .support: navigator.push(.contact)
        case .cancel, .cancelTrial: model.startCancelling()
        case .keepTrial, .resume, .keepYearly, .cancelPause, .resumeNow: Task { await model.run(action) }
        }
    }
}

// MARK: - Cancel and pause

struct CancelSheet: View {
    @Bindable var model: CancelModel
    let close: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: model.title).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("cancel-title")
            page
            if let problem = model.problem { RCBanner(problem, kind: .bad).accessibilityIdentifier("cancel-problem") }
            buttons
        }
        .fixedSize(horizontal: false, vertical: true)
        .rcAnimation(RCMotion.fade, value: model.page)
        .onChange(of: model.page) { AccessibilityNotification.ScreenChanged().post() }
    }

    private var end: String { model.view.periodEnd?.membershipDay(model.zone, isLong: true) ?? "the last day" }
    private var trialEnd: String { (model.view.trial.endsAt ?? model.view.periodEnd)?.membershipDay(model.zone) ?? "the last day" }

    @ViewBuilder private var page: some View {
        switch model.page {
        case .trial:
            words("Your trial ends on \(trialEnd). You won’t be charged. Your games and saved mistakes stay in your account. This is your one free trial, so you can’t start another.")
        case .offer:
            words("If you cancel, your membership stays until \(end). After that your games and saved mistakes stay, but new games aren’t analysed, and puzzles and the coach stop.")
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                    Text("Pause for a month").rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                    Text(verbatim: "No charge in \(model.pauseMonth). Everything resumes on \(model.pauseEnd).")
                        .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButton("Pause Instead", kind: .secondary, fills: true, isLoading: model.isWorking, loadingTitle: "Pausing…") { Task { await model.pause() } }
                        .accessibilityIdentifier("cancel-pause")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .reason:
            VStack(alignment: .leading, spacing: 0) {
                Text("What is the main reason?").rcTextStyle(RCType.button).foregroundStyle(RCColor.text).padding(.bottom, RCSpacing.s4)
                    .accessibilityAddTraits(.isHeader)
                ForEach(Cancellation.Feedback.offered, id: \.self) { reason in
                    RCRadioRow(reason.title, isOn: model.feedback == reason) { model.feedback = reason }
                        .accessibilityIdentifier("cancel-reason-\(reason.rawValue)")
                }
            }
            .disabled(model.isWorking)
            RCField("Anything we should know? (optional)") { RCTextArea("What would have kept you?", text: $model.comment, limit: 1000) }
                .disabled(model.isWorking)
            Text(verbatim: model.isTrial
                ? "Your trial ends on \(trialEnd). You won’t be charged." : "You keep your membership until \(end). Nothing more is charged.")
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        case .done:
            words(
                model.isTrial
                    ? "Your trial ends on \(trialEnd). You won’t be charged. Until then everything works as before."
                    : "Your membership ends on \(model.changed?.periodEnd?.membershipDay(model.zone, isLong: true) ?? end). Until then everything works as before. You can resume it here with one tap.")
        case .paused:
            words("Paused until \(model.changed?.pause?.until.membershipDay(model.zone) ?? model.pauseEnd). No charge in \(model.pauseMonth). Your Mistake Bank and history stay as they are.")
        }
    }

    private func words(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var buttons: some View {
        VStack(spacing: RCSpacing.s8) {
            switch model.page {
            case .trial, .offer:
                RCButton(model.isTrial ? "Keep My Trial" : "Keep Membership", size: .large, fills: true) { close() }
                    .accessibilityIdentifier("cancel-keep")
                RCButton("Continue to Cancel", kind: .text) { model.goOn() }
                    .accessibilityIdentifier("cancel-continue")
            case .reason:
                RCButton(model.isTrial ? "Keep My Trial" : "Keep Membership", size: .large, fills: true) { close() }
                    .accessibilityIdentifier("cancel-keep")
                RCButton("Confirm Cancel", kind: .dangerOutline, size: .large, fills: true, isLoading: model.isWorking, loadingTitle: "Cancelling…") {
                    Task { await model.confirm() }
                }
                .disabled(model.feedback == nil)
                .accessibilityIdentifier("cancel-confirm")
            case .done, .paused:
                RCButton("Back to Membership", size: .large, fills: true) { close() }
                    .accessibilityIdentifier("cancel-done")
            }
        }
        .disabled(model.isWorking && model.page != .reason)
    }
}
