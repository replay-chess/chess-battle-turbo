import Foundation
import RCData

/// The words of the coach (`apps/web/lib/coach/copy.ts`).
enum CoachText {
    static let illegal = "That move isn’t legal here."
    static let inFlight = "Still answering your last question on another device."
    static let gone = "This conversation is no longer available. Go back and open it again."
    static let checked = "Every answer is checked against the engine before you see it."

    static func burst(_ seconds: Int) -> String {
        seconds > 0 ? "Too many questions at once. Try again in \(seconds) s." : "You can ask again."
    }

    /// Why no more questions go out, and until when.
    static func limit(_ quota: CoachQuota) -> String {
        let day = date(quota.resetsAt)
        return switch (quota.period, quota.scope) {
        case (.trial, .day): "You’ve used today’s trial questions. They reset \(clock(quota.resetsAt))."
        case (.trial, _): "You’ve used the coach questions included in your trial. Full fair use starts with your membership on \(day)."
        case (_, .day): "You’ve reached today’s fair-use limit for coach questions. It resets \(clock(quota.resetsAt))."
        default: "You’ve reached this month’s fair-use limit for coach questions. It resets on \(day)."
        }
    }

    /// "Fair-use pause · resets 00:00 · in 5h 12m"
    static func pause(_ quota: CoachQuota, now: Date) -> String {
        let left = max(0, quota.resetsAt.timeIntervalSince(now))
        if quota.period == .trial, let scope = quota.scope, scope != .day {
            return "Fair-use pause · membership starts \(date(quota.resetsAt))"
        }
        if left >= 24 * 3600 { return "Fair-use pause · resets \(date(quota.resetsAt))" }
        let minutes = Int(left / 60)
        let time = hour(quota.resetsAt)
        return "Fair-use pause · resets \(time) · in " + (minutes >= 60 ? "\(minutes / 60)h \(minutes % 60)m" : "\(minutes)m")
    }

    /// The day ends where the member's account is, which is not always where the phone is.
    private static func clock(_ date: Date) -> String {
        Calendar.current.startOfDay(for: date) == date ? "at midnight in your time zone" : "at \(hour(date))"
    }

    private static func hour(_ date: Date) -> String {
        date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(Locale(identifier: "en_GB")))
    }

    /// "1 Dec"
    private static func date(_ date: Date) -> String {
        date.formatted(.dateTime.day().month(.abbreviated).locale(Locale(identifier: "en_GB")))
    }

    /// One line, no control characters, single spaces.
    static func clean(_ question: String) -> String {
        String(String.UnicodeScalarView(question.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : $0 }))
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The first sentence of a fallback has the engine's line, the rest says why.
    static func fallback(_ text: String) -> (line: String, reason: String?) {
        guard let end = text.range(of: ").") else { return (text, nil) }
        let reason = text[end.upperBound...].trimmingCharacters(in: .whitespaces)
        return (String(text[..<end.upperBound]), reason.isEmpty ? nil : reason)
    }

    static func line(_ line: CoachLine) -> String {
        var number = line.moveNo
        var side = line.sideToMove
        let moves = line.san.enumerated().map { index, san in
            defer {
                if side == .black { number += 1 }
                side = side.opposite
            }
            return side == .white ? "\(number).\(san)" : index == 0 ? "\(number)…\(san)" : san
        }
        return "\(moves.joined(separator: " ")) (\(line.evalText))"
    }

    static func check(_ source: CoachCheck.Source) -> String {
        switch source {
        case .engine, .unknown: "Checked: legal here, from the engine’s line"
        case .game: "Checked: the move played in this game"
        case .tool: "Checked: legal here, confirmed by the engine"
        case .whatif: "Checked: legal in this what-if line"
        }
    }

    /// In place of the composer when there is no membership. No price and no trial: both come from the store.
    static func members(_ reason: PaywallReason) -> (title: String, message: String, button: String) {
        switch reason {
        case .trialAvailable:
            ("The coach is for members", "Ask about any move of your games. \(checked)", "See Membership")
        case .trialUsed, .expired:
            ("Your membership has ended", "Renew to keep asking the coach. Your games, reviews and Mistake Bank are saved.", "Renew Membership")
        case .paymentFailed:
            ("Your last payment didn’t go through", "Update your payment method to keep asking the coach.", "Update Payment Method")
        case .paused:
            ("Your membership is paused", "Resume it to keep asking the coach. Your games, reviews and Mistake Bank are saved.", "Resume Membership")
        }
    }
}
