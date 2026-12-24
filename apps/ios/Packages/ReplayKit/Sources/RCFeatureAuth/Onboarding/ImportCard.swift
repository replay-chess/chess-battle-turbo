import Foundation
import RCData
import RCDesign
import SwiftUI

/// What the import card says (`apps/web/lib/onboarding/import-card.ts`).
struct ImportCard: Hashable {
    enum Place { case activating, done }
    enum Bar: Hashable {
        /// Something is going on: a line that has no length yet.
        case open
        case share(Double)
    }

    var title: String
    /// "212 / 480"
    var count: String?
    var isBad = false
    var bar: Bar?
    var hint: String
    /// The import that "Retry Import" starts again.
    var retry: String?

    init(
        _ status: ImportStatus?, linked: [ChessProvider], isMember: Bool, isTrial: Bool, place: Place, secondsLeft: Double? = nil
    ) {
        let run = status?.runs.first { $0.status != .cancelled && $0.status != .unknown }
        let tail = place == .activating ? "Runs in the background either way." : "We’ll show your first review on Home."
        let what = isTrial ? "your trial" : "your membership"
        title = "Importing Games"

        guard let run else {
            if linked.isEmpty {
                title = "Your Games"
                hint = "Link Chess.com or Lichess any time in Settings · Connected accounts."
            } else if isMember {
                bar = .open
                hint = "Starting the import. \(tail)"
            } else {
                hint = Self.waiting(what, place)
            }
            return
        }
        let site = run.provider.siteName
        switch run.status {
        case .queued:
            bar = .open
            if run.imported > 0, let total = run.total { count = "\(run.imported.formatted()) / \(total.formatted())" }
            hint =
                run.error?.code == .rateLimited
                ? "\(site) asked us to slow down; the import carries on by itself. \(tail)" : "Starting the import. \(tail)"
        case .running:
            if run.phase == .saving, let total = run.total, total > 0 {
                let saved = min(run.imported, total)
                count = "\(saved.formatted()) / \(total.formatted())"
                bar = .share(Double(saved) / Double(total))
                hint = place == .done ? secondsLeft.map { "\(Self.time($0)) left. \(tail)" } ?? tail : tail
            } else {
                if run.seen > 0 { count = "\(run.seen.formatted()) found" }
                bar = .open
                hint = tail
            }
        case .done:
            title = "Imported"
            count = Self.games(run.imported)
            hint = run.imported == 0 ? "Nothing to import yet. Your first game here starts your Mistake Bank." : Self.firstReview(status?.firstReview)
        case .failed:
            isBad = true
            if let total = run.total, total > 0 {
                title = "Import Stopped at \(run.imported.formatted()) of \(total.formatted())"
            } else {
                title = "Import Stopped at \(Self.games(run.imported))"
            }
            switch run.error?.code {
            case .notFound: hint = "\(site) can’t find this account any more. Check it in Settings · Connected accounts."
            case .closed: hint = "\(site) says this account is closed. Check it in Settings · Connected accounts."
            default:
                hint = "\(site) stopped answering. We’ll retry in the background, or you can now."
                if isMember { retry = run.ref }
            }
        case .waitingForMembership, .cancelled, .unknown:
            hint = Self.waiting(what, place)
        }
    }

    private static func waiting(_ what: String, _ place: Place) -> String {
        place == .activating ? "Waiting for \(what) to start. Runs in the background either way." : "Starts as soon as \(what) is confirmed."
    }

    private static func games(_ count: Int) -> String { "\(count.formatted()) \(count == 1 ? "game" : "games")" }

    private static func firstReview(_ review: ImportStatus.FirstReview?) -> String {
        guard let review, review.analysisStatus == .done else { return "Your first review is being prepared." }
        switch review.momentsCount {
        case nil: return "Your first review is ready. It’s first on Home."
        case 0: return "Your last game was clean. Nice."
        case let count?: return "The coach found \(count) \(count == 1 ? "moment" : "moments") in your last game. They’re first on Home."
        }
    }

    static func time(_ seconds: Double) -> String {
        if seconds < 60 { return "Less than a minute" }
        if seconds < 90 { return "About a minute" }
        return "About \(Int((seconds / 60).rounded())) minutes"
    }

    /// True while nothing about the import will change any more.
    static func isSettled(_ status: ImportStatus) -> Bool {
        guard let run = status.runs.first else { return false }
        if run.status == .failed { return true }
        guard run.status == .done else { return false }
        return run.imported == 0 || status.firstReview?.analysisStatus == .done
    }
}

struct ImportCardView: View {
    let card: ImportCard
    let isRetrying: Bool
    let retry: @MainActor (String) -> Void

    var body: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                        title.fixedSize()
                        Spacer(minLength: 0)
                        count.fixedSize()
                    }
                    VStack(alignment: .leading, spacing: RCSpacing.s4) {
                        title
                        count
                    }
                }
                switch card.bar {
                case .open: OpenBar()
                case .share(let share): RCProgressBar(share, label: "Games imported")
                case nil: EmptyView()
                }
                Text(verbatim: card.hint).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
                if let ref = card.retry {
                    RCButton("Retry Import", kind: .secondary, size: .small, isLoading: isRetrying, loadingTitle: "Retrying…") { retry(ref) }
                        .padding(.top, RCSpacing.s4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("import-card")
    }

    private var title: some View {
        Text(verbatim: card.title).rcTextStyle(RCType.overline).foregroundStyle(card.isBad ? RCColor.bad : RCColor.textSoft)
    }

    private var count: some View {
        Text(verbatim: card.count ?? "").rcTextStyle(RCType.move).foregroundStyle(RCColor.text)
    }
}

/// A line without a length: a part of it runs through. Under Reduce Motion it stands still.
private struct OpenBar: View {
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            TimelineView(.animation(paused: reduceMotion)) { context in
                let time = context.date.timeIntervalSinceReferenceDate / RCMotion.routeProgress.duration
                let part = reduceMotion ? 0 : time.truncatingRemainder(dividingBy: 1)
                RCColor.accent
                    .frame(width: proxy.size.width * Self.share)
                    .offset(x: reduceMotion ? 0 : (part * (1 + Self.share) - Self.share) * proxy.size.width)
            }
        }
        .frame(height: RCSize.progress)
        .background(RCColor.border, ignoresSafeAreaEdges: [])
        .clipped()
        .accessibilityHidden(true)
    }

    private static let share: CGFloat = 0.3
}
