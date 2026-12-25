import RCData
import RCDesign
import SwiftUI

struct PaywallScreen: View {
    let reason: PaywallReason
    let context: PaywallContext
    @Environment(\.services) private var services

    var body: some View { PaywallView(PaywallModel(reason, context: context, services: services)) }
}

/// What a membership is, what it costs in this person's App Store, and the button.
struct PaywallView: View {
    @State private var model: PaywallModel
    @State private var showsStore = false
    @Environment(\.navigator) private var navigator

    init(_ model: @autoclosure @escaping () -> PaywallModel) { _model = State(initialValue: model()) }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    if model.page == .welcome { WelcomeMember(model: model) } else { sale }
                }
                .frame(maxWidth: RCSize.readableMaxWidth, alignment: .leading)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s16)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .safeAreaInset(edge: .bottom, spacing: 0) { footer }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.load() }
        .storeSubscriptions(isPresented: $showsStore)
        .onChange(of: model.isMember) { model.membershipChanged() }
        .onChange(of: model.notice) { _, notice in if let notice { AccessibilityNotification.Announcement(notice.text).post() } }
        .onChange(of: model.page) { AccessibilityNotification.ScreenChanged().post() }
    }

    private var header: some View {
        ZStack {
            Text("Membership").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
            HStack {
                Spacer()
                RCIconButton(.close, label: "Close", kind: .ghost) { navigator.dismiss() }
                    .padding(.trailing, -RCSpacing.s12)
                    .accessibilityIdentifier("paywall-close")
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, RCSpacing.screenMargin)
        .frame(height: RCSize.topBar)
        .background { RCColor.bg.ignoresSafeArea(edges: .top) }
    }

    // MARK: Before the purchase

    @ViewBuilder private var sale: some View {
        if let notice = model.notice { NoticeBanner(notice: notice, model: model, showsStore: $showsStore) }
        PaywallHead("Coaching built from your own games.", art: model.isLapsed ? .membershipEnded : .membership)
        switch model.page {
        case .offers:
            switch model.purchases.offers {
            case .loading: loading
            case .ready: plans
            case .unavailable:
                RCBanner("Couldn’t load the plans from the App Store.", kind: .warn, action: ("Try Again", { Task { await model.load() } }))
                    .accessibilityIdentifier("paywall-unavailable")
                RCCard("Coaching") { BenefitRows() }
            }
            HowItWorks()
            links
        case .closed, .elsewhere, .welcome:
            RCCard("Coaching") { BenefitRows() }
            HowItWorks()
        }
    }

    @ViewBuilder private var plans: some View {
        let products = model.purchases.products
        if products.count > 1 {
            RCSegmented(products.map(\.plan), selection: $model.plan, detail: { $0 == .yearly ? StoreOffer.saving(products) : nil }) { $0.title }
                .disabled(model.isBusy)
                .accessibilityIdentifier("paywall-plans")
        }
        if let offer = model.offer {
            RCPlanCard("Coaching", price: offer.price, period: offer.period, note: offer.note, features: []) {
                BenefitRows()
                Text(verbatim: offer.terms).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
                if offer.plan == .lifetime {
                    Text("A subscription that runs already goes on. Cancel it in your App Store account.")
                        .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var loading: some View {
        RCSkeletonGroup {
            VStack(spacing: RCSpacing.s16) {
                RCSkeleton(height: RCSize.button)
                RCSkeleton(height: 380)
            }
        }
        .accessibilityLabel("Loading the plans")
    }

    private var links: some View {
        RCFlow(spacing: RCSpacing.s16, rowSpacing: 0) {
            RCButton("Restore Purchases", kind: .text, isLoading: model.purchases.activity == .restoring, loadingTitle: "Restoring…") {
                Task { await model.restore() }
            }
            .disabled(model.isBusy && model.purchases.activity != .restoring)
            .accessibilityIdentifier("paywall-restore")
            RCButton("Terms", kind: .text) { navigator.present(.legal(.terms)) }
            RCButton("Privacy", kind: .text) { navigator.present(.legal(.privacy)) }
        }
        .padding(.horizontal, -RCSpacing.s4)
    }

    // MARK: Buttons

    @ViewBuilder private var footer: some View {
        switch model.page {
        case .offers:
            if let offer = model.offer {
                bar {
                    RCButton(offer.button, size: .large, fills: true, isLoading: model.isBuying, loadingTitle: model.busyTitle) {
                        Task { await model.buy() }
                    }
                    .disabled(model.isBusy && !model.isBuying)
                    .accessibilityIdentifier("paywall-buy")
                    Text(verbatim: offer.short).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                        // The card above has the same in full, at any size. This line leaves it room.
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        case .closed: bar { RCButton("OK", size: .large, fills: true) { navigator.dismiss() } }
        case .elsewhere:
            bar {
                if model.notice?.help == .manage {
                    RCButton("Manage Subscription", trailingIcon: .externalLink, size: .large, fills: true) { showsStore = true }
                } else {
                    RCButton("Open Membership", trailingIcon: .forward, size: .large, fills: true) {
                        navigator.dismiss()
                        navigator.push(.membership)
                    }
                    .accessibilityIdentifier("paywall-membership")
                }
            }
        case .welcome:
            bar {
                RCButton("Continue", trailingIcon: .forward, size: .large, fills: true) { navigator.dismiss() }
                    .accessibilityIdentifier("paywall-continue")
            }
        }
    }

    private func bar(@ViewBuilder _ content: () -> some View) -> some View {
        VStack(spacing: RCSpacing.s8) { content() }
            .frame(maxWidth: RCSize.readableMaxWidth)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.sheetGap)
            .padding(.bottom, RCSpacing.s8)
            .frame(maxWidth: .infinity)
            .background { RCColor.bg.ignoresSafeArea(edges: .bottom) }
            .overlay(alignment: .top) { RCRule() }
    }
}

extension PaywallModel {
    var isBuying: Bool {
        switch purchases.activity {
        case .buying, .activating: true
        case .none, .restoring: false
        }
    }
    var busyTitle: String { purchases.activity == .activating ? "Activating…" : "Opening the App Store…" }
}

private struct NoticeBanner: View {
    let notice: PaywallModel.Notice
    let model: PaywallModel
    @Binding var showsStore: Bool

    var body: some View {
        RCBanner(notice.text, kind: kind, action: action).accessibilityIdentifier("paywall-notice")
    }

    private var kind: RCBanner.Kind {
        switch notice.kind {
        case .info: .info
        case .good: .good
        case .warn: .warn
        case .bad: .bad
        }
    }

    /// Only what the bar at the bottom does not offer.
    private var action: (title: String, run: @MainActor () -> Void)? {
        switch notice.help {
        case .checkAgain: ("Check Again", { Task { await model.checkAgain() } })
        case .tryAgain: ("Try Again", { Task { await model.load() } })
        case .manage where model.page == .welcome: ("Manage Subscription", { showsStore = true })
        case .manage, .openMembership, nil: nil
        }
    }
}

/// "Coach review · Every game", a line each.
struct BenefitRows: View {
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(MembershipBenefits.rows.enumerated()), id: \.offset) { i, row in
                if i > 0 { RCRule(RCColor.borderSubtle) }
                let layout =
                    textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s12))
                layout {
                    Text(verbatim: row.name).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: row.value).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                }
                .padding(.vertical, RCSpacing.s8)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

private struct HowItWorks: View {
    private static let steps = [
        ("Link Chess.com or Lichess.", "Your games import on their own."), ("Analyse every game.", "The coach explains the moments that decided it."),
        ("Spot your patterns.", "See the mistakes you make again and again."), ("Solve your puzzles.", "Daily sets built from those mistakes."),
    ]

    var body: some View {
        RCCard("How it works") {
            VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                ForEach(Array(Self.steps.enumerated()), id: \.offset) { i, step in
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                        Text(verbatim: "0\(i + 1)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                        (Text(verbatim: step.0).font(RCType.uiStrong.font).foregroundStyle(RCColor.text) + Text(verbatim: " " + step.1))
                            .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}

/// The serif title with a picture beside it, which gives way to the largest text.
private struct PaywallHead: View {
    let title: String
    let art: RCArt
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ title: String, art: RCArt) {
        self.title = title
        self.art = art
    }

    var body: some View {
        HStack(spacing: RCSpacing.s12) {
            Text(verbatim: title).rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            if art.isAvailable, !textSize.isAccessibilitySize {
                art.image.resizable().scaledToFit().frame(width: 104, height: 104).accessibilityHidden(true)
            }
        }
    }
}

/// After the purchase.
private struct WelcomeMember: View {
    let model: PaywallModel
    @State private var showsStore = false

    private var title: String {
        if model.wasMember { return "You’re already a member." }
        return model.trial?.active == true ? "Your free trial has started." : "Your membership is active."
    }

    var body: some View {
        RCTag("Active", tone: .good, size: .tint, icon: .selected)
        PaywallHead(title, art: .membership).accessibilityIdentifier("paywall-welcome")
        Text(verbatim: model.wasMember ? "There is nothing to buy. All of this is yours already." : "Your games are analysed from now on, and your first puzzles come from your own mistakes.")
            .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            .fixedSize(horizontal: false, vertical: true)
        if let notice = model.notice { NoticeBanner(notice: notice, model: model, showsStore: $showsStore).storeSubscriptions(isPresented: $showsStore) }
        RCCard("Included in your membership") { RCFeatureList(MembershipBenefits.short) }
    }
}
