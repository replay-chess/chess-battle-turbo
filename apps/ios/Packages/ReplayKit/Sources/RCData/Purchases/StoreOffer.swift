import Foundation

/// The words of one plan on the paywall and in onboarding (docs/native/analysis/02 §9.5, §9.6, ARCHITECTURE R29). Every
/// price comes from the store, and a trial is named only when the store gives one.
public struct StoreOffer: Hashable, Sendable {
    public var plan: StorePlan
    /// "Monthly"
    public var name: String
    /// "$5.00"
    public var price: String
    /// "a month", "a year", "once"
    public var period: String
    /// "Cancel any time", "About $4.17 a month"
    public var note: String
    /// "Start 7-Day Free Trial"
    public var button: String
    /// Next to the button: what is charged, when, and how to stop it.
    public var terms: String
    /// The same in one line, below the button.
    public var short: String
    public var trialDays: Int?

    /// `now` and `timeZone` for the day of the first charge.
    public init(_ product: StoreProduct, now: Date, timeZone: TimeZone = .current) {
        plan = product.plan
        price = product.price
        trialDays = product.trialDays
        name = plan.title
        switch plan {
        case .monthly:
            period = "a month"
            note = "Cancel any time"
        case .yearly:
            period = "a year"
            note = product.monthlyPrice.map { "About \($0) a month" } ?? "Billed once a year"
        case .lifetime:
            period = "once"
            note = "Nothing renews"
        }
        if let days = product.trialDays {
            button = "Start \(days)-Day Free Trial"
            let end = now.addingTimeInterval(Double(days) * 86_400)
            var style = Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: timeZone)
            style = style.day().month(.wide)
            short = "Then \(product.price) \(period) from \(end.formatted(style)), unless you cancel before."
            terms =
                "Nothing is charged today. Your App Store account is charged \(product.price) on \(end.formatted(style)), then every "
                + "\(plan == .yearly ? "year" : "month"), unless you cancel at least a day before. Free trials are offered by the App Store, one "
                + "per person."
        } else if plan == .lifetime {
            button = "Get Lifetime Access"
            short = "One payment of \(product.price). It never renews."
            terms = "One payment of \(product.price), charged to your App Store account today. It never renews."
        } else {
            button = "Start Coaching"
            short = "\(product.price) \(period). It renews by itself until you cancel."
            terms =
                "\(product.price) \(period), charged to your App Store account today. It renews by itself until you cancel, at least a day "
                + "before the next charge. You can cancel in your App Store account."
        }
    }

    /// "−17%": what a year saves against twelve months. Nil when it saves nothing, or without both prices.
    public static func saving(_ products: [StoreProduct]) -> String? {
        guard let month = products.first(where: { $0.plan == .monthly }), let year = products.first(where: { $0.plan == .yearly }),
            month.amount > 0
        else { return nil }
        let share = 1 - NSDecimalNumber(decimal: year.amount).doubleValue / (12 * NSDecimalNumber(decimal: month.amount).doubleValue)
        let percent = Int((share * 100).rounded())
        return percent > 0 ? "−\(percent)%" : nil
    }
}

extension StorePlan {
    public var title: String {
        switch self {
        case .monthly: "Monthly"
        case .yearly: "Yearly"
        case .lifetime: "Lifetime"
        }
    }
}

/// What a membership has, in the words of our own site (`apps/web/lib/billing/copy.ts`).
public enum MembershipBenefits {
    public static let short = [
        "Analysis of every Chess.com and Lichess game you play", "Your recurring mistakes, found and ranked",
        "Daily puzzles built from your own mistakes", "Ask the coach about any move, fair use applies",
    ]

    /// Name and what you get, one line each.
    public static let rows: [(name: String, value: String)] = [
        ("Your games", "Auto-analysed"), ("Coach review", "Every game"), ("Mistake Bank", "Every mistake"),
        ("Weakness Profile", "All patterns"), ("Mistake puzzles", "New set daily"), ("Ask the coach", "Any move, fair use"),
        ("Legend lessons", "Full library"),
    ]
}
