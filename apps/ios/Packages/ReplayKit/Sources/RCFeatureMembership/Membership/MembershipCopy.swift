import Foundation
import RCData
import RCDesign

/// The plan card in words, and the buttons this app may show (docs/native/analysis/02 §8.2, §9.6). A price only appears for
/// a plan of the App Store, and only as the store writes it (ARCHITECTURE R11, R29).
struct MembershipCopy: Hashable {
    enum Action: Hashable {
        case seePlans, renew, cancel, cancelTrial, keepTrial, resume, keepYearly, cancelPause, resumeNow, manageInStore, support

        var title: String {
            switch self {
            case .seePlans: "See Plans"
            case .renew: "Renew Membership"
            case .cancel: "Cancel Membership"
            case .cancelTrial: "Cancel Trial"
            case .keepTrial: "Keep My Trial"
            case .resume: "Resume Membership"
            case .keepYearly: "Keep Yearly"
            case .cancelPause: "Cancel Pause"
            case .resumeNow: "Resume Now"
            case .manageInStore: "Manage Subscription"
            case .support: "Get Support"
            }
        }
    }

    struct Strip: Hashable {
        var day: Int
        var of: Int
        var text: String
    }

    var tag: String
    var tone: RCTone
    var title: String
    var line: String?
    var note: String?
    var strip: Strip?
    /// A failed payment.
    var problem: String?
    /// "Billed by the App Store."
    var biller: String?
    var main: Action?
    var other: Action?
    /// It has the member's list with checks; without a membership the same list is what there would be.
    var isMember: Bool
    private(set) var hasEnded = false

    init(_ view: MembershipView, offers: Bool, products: [StoreProduct] = [], now: Date, zone: TimeZone) {
        func day(_ date: Date?) -> String { date?.membershipDay(zone) ?? "the last day" }
        func long(_ date: Date?) -> String { date?.membershipDay(zone, isLong: true) ?? "the last day" }

        let store = view.managedBy == .appStore
        let onWeb = view.managedBy == nil || view.managedBy == .web
        let can = view.actions
        /// "$5.00 a month"
        let price: String? = store
            ? products.first { $0.plan.rawValue == view.plan.key?.rawValue }.map { "\($0.price) \($0.plan == .yearly ? "a year" : "a month")" } : nil
        let cycle = view.plan.interval == .year ? "Billed yearly" : "Billed monthly"

        title = "Coaching"
        tone = .good
        tag = "Active"
        isMember = true
        switch view.managedBy {
        case .appStore: biller = "Billed by the App Store."
        case .googlePlay: biller = "Billed by Google Play. You can change it on the Android phone where you started it."
        case .web, .unknown, nil: biller = nil
        }
        if store { main = .manageInStore }

        switch view.state {
        case .active, .activeYearly:
            if view.state == .activeYearly { title = "Coaching · yearly" }
            line = price ?? cycle
            if let end = view.periodEnd {
                note = end > now ? "Renews on \(long(end))" : "We haven’t been able to confirm your renewal yet. Your access continues."
            }
            if onWeb, can.cancel { other = .cancel }
        case .lifetime:
            tag = "Lifetime"
            title = "Coaching · lifetime"
            line = "Yours for life"
            note = "No renewals, nothing more to pay."
            if store { main = nil }
        case .trial:
            tag = "Trial"
            tone = .warn
            line = "Trial · \(view.trial.daysLeft) \(view.trial.daysLeft == 1 ? "day" : "days") left"
            note =
                "The first charge is on \(day(view.trial.endsAt))\(price.map { ", then \($0)" } ?? ""). Cancel before and you won’t be charged. One free trial per person."
            strip = Self.strip(view.trial, "first charge \(day(view.trial.endsAt))")
            if onWeb, can.cancel { other = .cancelTrial }
        case .trialCancelled:
            tag = "Trial ends \(day(view.trial.endsAt))"
            tone = .warn
            line = "Your trial ends on \(day(view.trial.endsAt))"
            note = "You won’t be charged. Everything works until then."
            strip = Self.strip(view.trial, "ends \(day(view.trial.endsAt))")
            if onWeb, can.resume { main = .keepTrial }
        case .cancelling:
            tag = "Cancels \(day(view.periodEnd))"
            tone = .warn
            if let end = view.periodEnd, end <= now {
                line = "Ending now"
                note = "Nothing more is charged."
            } else {
                line = "Ends on \(long(view.periodEnd))"
                note = "\(view.cancelledAt.map { "You cancelled on \(day($0)). " } ?? "")Everything stays until then; nothing more is charged."
            }
            if onWeb, can.resume { main = .resume }
        case .switching:
            tag = "Switching"
            tone = .warn
            title = "Coaching · yearly"
            line = "Yearly until \(long(view.scheduledChange?.effectiveAt ?? view.periodEnd))"
            note = "Then monthly. The switch happens at renewal."
            if onWeb, can.keepYearly { main = .keepYearly }
        case .pastDue:
            tag = "Payment issue"
            tone = .bad
            line = "Payment issue"
            note = view.periodEnd.map { $0 > now ? "Access until \(long($0)) while we retry" : "Your membership is on hold" }
            let failed = view.payment.lastFailedAt.map { "Your payment on \(day($0)) didn’t go through." } ?? "Your last payment didn’t go through."
            if store {
                problem = "\(failed) Update your payment method in the App Store."
            } else {
                let retry = view.payment.nextRetryAt.map { " We will retry on \(day($0))." } ?? " We’re retrying it."
                problem = failed + retry + (view.periodEnd.map { $0 > now ? " You keep your membership until \(day($0))." : "" } ?? "")
                main = .support
            }
        case .paused:
            tag = "Paused"
            tone = .warn
            if let pause = view.pause, pause.phase == .scheduled {
                line = "Pause starts \(day(pause.from)) · resumes \(day(pause.until))"
                note = "Everything works until \(day(pause.from)). No charge in \(pause.from.membershipMonth(zone))."
                if onWeb, can.cancelPause { main = .cancelPause }
            } else {
                line = "Paused until \(day(view.pause?.until))"
                note =
                    "\(view.pause.map { "No charge in \($0.from.membershipMonth(zone)). " } ?? "")Everything resumes on \(day(view.pause?.until)). Your games and Mistake Bank stay as they are."
                if onWeb, can.resumeNow { main = .resumeNow }
            }
        case .expired:
            tag = "Ended"
            hasEnded = true
            tone = .neutral
            line = view.periodEnd.map { "Ended on \(long($0))" } ?? "Your membership has ended"
            // The App Store decides whether there is another free trial (ARCHITECTURE R29): the page must not deny what its own
            // button leads to.
            let isTrialGone = offers && view.trial.used && !products.isEmpty && products.allSatisfy { $0.trialDays == nil }
            note = "\(isTrialGone ? "Your free trial has been used. " : "")Your games, reviews and Mistake Bank are all still here."
            isMember = false
            biller = nil
            main = offers ? .renew : nil
        case .free, .unknown:
            tag = "Inactive"
            tone = .neutral
            title = "No Membership"
            line = nil
            note = "A membership has your games analysed and turned into practice."
            isMember = false
            biller = nil
            main = offers ? .seePlans : nil
        }

        if view.notes.contains(.adminNoMembership) {
            note = "Admin access doesn’t need a membership."
            isMember = true
            main = nil
        } else if view.notes.contains(.paywallOff), !isMember {
            note = "Everything is open right now, also without a membership."
            isMember = true
        }
    }

    private static func strip(_ trial: MembershipView.Trial, _ text: String) -> Strip? {
        guard let day = trial.day else { return nil }
        let length = max(day, trial.startedAt.flatMap { start in trial.endsAt.map { Int(($0.timeIntervalSince(start) / 86_400).rounded()) } } ?? 7)
        return Strip(day: day, of: length, text: "Day \(day) of \(length) · \(text)")
    }
}
