import RCData
import RCDesign
import SwiftUI

// MARK: - Plan (ON6)

struct PlanStep: View {
    @Bindable var model: OnboardingModel

    var body: some View {
        OnboardingPage {
            StepTitle(title, lead, art: .onbPlan)
            if let problem = model.planProblem { RCBanner(problem, kind: .bad).accessibilityIdentifier("plan-problem") }
            if model.purchases.isOpen {
                switch model.purchases.offers {
                case .loading: loading
                case .ready: offers
                case .unavailable: unavailable
                }
            } else {
                RCCard("Coaching") { RCFeatureList(MembershipBenefits.short) }
            }
            WhenTable(isLinked: !model.linked.isEmpty)
            if model.purchases.isOpen { PurchaseLinks(model: model) }
        } footer: {
            if model.purchases.isOpen {
                if let offer = model.offer {
                    RCButton(offer.button, size: .large, fills: true, isLoading: isBuying, loadingTitle: "Opening the App Store…") {
                        Task { await model.buy() }
                    }
                    .disabled(model.isBusy && !isBuying)
                    .accessibilityIdentifier("plan-buy")
                    Text(verbatim: offer.short).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                        // The card above has the same in full, at any size. This line leaves it room.
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .fixedSize(horizontal: false, vertical: true)
                }
                RCButton("Not Now", kind: .text) { model.declinePlan() }
                    .disabled(model.isBusy)
                    .accessibilityIdentifier("plan-notnow")
            } else {
                RCButton("Go to Home", trailingIcon: .forward, size: .large, fills: true) { model.declinePlan() }
                    .accessibilityIdentifier("plan-notnow")
            }
        }
    }

    private var isBuying: Bool { if case .buying = model.purchases.activity { true } else { false } }

    private var title: String {
        guard model.purchases.isOpen else { return "What coaching adds." }
        return model.trialDays.map { "Start your \($0)-day free trial." } ?? "Start your membership."
    }

    private var lead: String {
        guard model.purchases.isOpen else { return "You can play the bots and look around without a membership. This is what it adds." }
        return model.trialDays == nil
            ? "Billing starts today. You can cancel any time in your App Store account."
            : "Nothing is charged today. You can cancel any time in your App Store account."
    }

    @ViewBuilder private var offers: some View {
        let plans: [StorePlan] = [.monthly, .yearly].filter { plan in model.purchases.products.contains { $0.plan == plan } }
        if plans.count > 1 {
            RCSegmented(
                plans, selection: $model.plan, hugs: true, detail: { $0 == .yearly ? StoreOffer.saving(model.purchases.products) : nil }
            ) { $0.title }
            .disabled(model.isBusy)
        }
        if let offer = model.offer {
            RCPlanCard("Coaching", price: offer.price, period: offer.period, note: offer.note, features: MembershipBenefits.short) {
                Text(verbatim: offer.terms).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var loading: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                RCSkeleton(width: 200, height: RCSize.button)
                RCSkeleton(height: 250)
            }
        }
        .accessibilityLabel("Loading the plans")
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCBanner("Couldn’t load the plans from the App Store.", kind: .warn, action: ("Try Again", { Task { await model.loadOffers() } }))
                .accessibilityIdentifier("plan-unavailable")
            RCCard("Coaching") { RCFeatureList(MembershipBenefits.short) }
        }
    }
}

/// Restore, and the pages that belong to a purchase.
private struct PurchaseLinks: View {
    let model: OnboardingModel
    @Environment(\.navigator) private var navigator

    var body: some View {
        RCFlow(spacing: RCSpacing.s16, rowSpacing: 0) {
            RCButton("Restore Purchases", kind: .text, isLoading: model.purchases.activity == .restoring, loadingTitle: "Restoring…") {
                Task { await model.restore() }
            }
            .disabled(model.isBusy && model.purchases.activity != .restoring)
            .accessibilityIdentifier("plan-restore")
            RCButton("Terms", kind: .text) { navigator.present(.legal(.terms)) }
            RCButton("Privacy", kind: .text) { navigator.present(.legal(.privacy)) }
        }
        .padding(.horizontal, -RCSpacing.s4)
    }
}

/// "What happens after you start."
private struct WhenTable: View {
    let isLinked: Bool

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
            line("When", "What you get", isHead: true)
            line("Today", isLinked ? "Recent games analysed" : "Games analysed as you play")
            line("Tomorrow", "First puzzles from your mistakes")
            line("Week 1", "Weakness Profile ready")
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
    }

    @ViewBuilder private func line(_ when: String, _ what: String, isHead: Bool = false) -> some View {
        if !isHead { RCRule(RCColor.borderSubtle) }
        GridRow {
            cell(when, isHead ? RCType.tag : RCType.ui, isHead ? RCColor.textSoft : RCColor.text)
            cell(what, isHead ? RCType.tag : RCType.uiStrong, isHead ? RCColor.textSoft : RCColor.text)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background(RCColor.accentTint, ignoresSafeAreaEdges: [])
        }
        .accessibilityElement(children: .combine)
        .accessibilityHidden(isHead)
    }

    private func cell(_ text: String, _ style: RCTextStyle, _ color: Color) -> some View {
        Text(verbatim: text).rcTextStyle(style).foregroundStyle(color)
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, RCSpacing.s8)
    }
}

// MARK: - Activating (ON7)

struct ActivatingStep: View {
    let model: OnboardingModel
    @Environment(\.navigator) private var navigator

    var body: some View {
        OnboardingPage(board: .legend("While you wait"), art: .onbImporting, hasFooter: model.waiting != nil) {
            if model.waiting == nil {
                HStack(spacing: RCSpacing.s8) {
                    RCSpinner(size: RCSize.iconControl)
                    StepLabel("Confirming your purchase")
                }
            } else {
                RCTag(model.waiting == .approval ? "Waiting for Approval" : "Still Waiting", tone: .warn, size: .tint, icon: .timeLeft)
            }
            StepTitle(title, text)
            if !model.linked.isEmpty { ImportCardView(card: model.importCard, isRetrying: false) { _ in } }
        } footer: {
            switch model.waiting {
            case .approval:
                RCButton("Go to Home", trailingIcon: .forward, size: .large, fills: true) { model.declinePlan() }
                    .accessibilityIdentifier("onboarding-next")
            case .server:
                RCButton(
                    "Check Again", icon: .retry, size: .large, fills: true, isLoading: model.purchases.activity == .activating,
                    loadingTitle: "Checking…"
                ) { Task { await model.checkAgain() } }
                    .accessibilityIdentifier("activating-check")
                RCButtonRow(spacing: RCSpacing.sheetGap) {
                    RCButton("Contact Support", kind: .secondary, size: .large, fills: true) { navigator.present(.contact) }
                    RCButton("Continue Without", kind: .secondary, size: .large, fills: true) { model.declinePlan() }
                }
            case nil: EmptyView()
            }
        }
    }

    private var title: String {
        switch model.waiting {
        case .approval: "Somebody has to approve it."
        case .server: "This is taking longer than usual."
        case nil: "Activating your membership…"
        }
    }

    private var text: String {
        switch model.waiting {
        case .approval: "Your membership starts by itself once the purchase is approved. You can use the app until then."
        case .server:
            "Your payment went through and is safe with the App Store. We keep asking in the background; your membership starts as soon as our server answers."
        case nil: "This usually takes a few seconds."
        }
    }
}

// MARK: - Done (ON8)

struct DoneStep: View {
    let model: OnboardingModel
    @Environment(\.navigator) private var navigator

    var body: some View {
        OnboardingPage(board: .legend("Wijk aan Zee · 1999 · White to move"), art: .onbDone) {
            RCFlow(spacing: RCSpacing.s6) {
                RCTag("Setup Complete", tone: .good, size: .tint, icon: .selected)
                if let trial = model.me?.entitlement.trial, trial.active {
                    RCTag(trial.daysLeft.map { "Trial · \($0) \($0 == 1 ? "day" : "days") left" } ?? "Trial", tone: .warn, size: .tint)
                }
            }
            StepTitle("You’re set.", text)
            if !model.linked.isEmpty {
                ImportCardView(card: model.importCard, isRetrying: model.isRetryingImport) { ref in Task { await model.retryImport(ref) } }
            } else {
                Text("Link Chess.com or Lichess any time in Settings · Connected accounts.")
                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
        } footer: {
            RCButton(
                "Go to Home", trailingIcon: .forward, size: .large, fills: true, isLoading: !model.canLeave, loadingTitle: "Almost there…"
            ) { model.leave(with: navigator) }
                .accessibilityIdentifier("onboarding-next")
            if model.isMember {
                RCButton("Play First Legend Position", kind: .secondary, size: .large, fills: true) {
                    model.leave(to: .legendStart(slug: "kasparov-topalov-1999", entry: .onboarding), with: navigator)
                }
                .disabled(!model.canLeave)
                .accessibilityIdentifier("done-legend")
            }
        }
    }

    private var text: String {
        let sites = model.linked.map(\.provider.siteName).sorted().joined(separator: " and ")
        return sites.isEmpty
            ? "Your first review and puzzle set land on Home after your first game here. Warm up with a classic position."
            : "The coach is analysing your \(sites) games now. Your first review and puzzle set land on Home. Warm up with a classic position while you wait."
    }
}
