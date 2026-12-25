import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// What the last page of a lesson says (docs/native/analysis/09 §5.8).
struct LessonCompleteView {
    let lesson: LessonPayload
    /// Of this run. Empty when the page is opened later.
    var results: LessonResults
    var stars: Int
    var saved: LessonSaved?
    /// The best result the server knew before.
    var best: Int

    var sentence: String {
        if results.isEmpty { return "You finished the lesson with \(LessonScore.label(stars))." }
        return LessonScore.sentence(results, script: LessonModel.script(lesson)).curly
    }

    /// "Best: 3 stars", only when this run was not the best one.
    var bestLine: String? {
        let best = max(best, saved?.bestStars ?? 0)
        return best > stars ? "Best: \(LearnText.count(best, "star"))" : nil
    }

    /// "Legend lesson · Morphy · 2 of 5"
    var eyebrow: String {
        LearnText.line([
            "Legend lesson", lesson.legend.short,
            lesson.legendIndex.total > 1 ? "\(lesson.legendIndex.order) of \(lesson.legendIndex.total)" : nil,
        ])
    }

    var milestone: String? { saved?.milestone == nil ? nil : "Milestone · first legend lesson finished" }

    /// Every lesson of the legend is done: said only when the server has answered.
    var isLast: Bool { saved != nil && saved?.next == nil }
}

/// LN7: the lesson is over.
struct LessonCompleteRoute: View {
    let slug: String
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var detail = Loader<LessonDetail>()
    @State private var finish: LessonFinish?
    @State private var size = CGSize.zero

    private var access: LearnAccess { LearnAccess(session: services.session) }
    private var isWide: Bool { size.width >= 700 && !textSize.isAccessibilitySize }

    /// Nil: there is no finished run, and the player opens instead.
    private var view: LessonCompleteView? {
        guard let value = detail.value else { return nil }
        if let finish {
            return LessonCompleteView(
                lesson: value.lesson, results: finish.results, stars: finish.stars, saved: finish.saved, best: value.progress?.bestStars ?? 0)
        }
        guard let run = value.progress, run.status == .completed else { return nil }
        return LessonCompleteView(lesson: value.lesson, results: [:], stars: run.lastStars, saved: nil, best: run.bestStars)
    }

    var body: some View {
        LearnPage {
            if let view {
                content(view)
            } else if let error = detail.error, detail.value == nil {
                failure(error)
            } else {
                LessonSkeleton()
            }
        } bottom: {
            if let view, !isWide { LearnActions { main(view) } }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .task(id: slug) { await load() }
        .task(id: finish?.writeID) { await waitForServer() }
        .onAppear { services.analytics.capture("learn_lesson_complete_viewed", ["lesson": .string(slug)]) }
    }

    @ViewBuilder private func content(_ view: LessonCompleteView) -> some View {
        if isWide {
            HStack(alignment: .top, spacing: RCSpacing.s40) {
                board(view, width: min(440, size.width * 0.45))
                VStack(alignment: .leading, spacing: RCSpacing.s24) {
                    words(view, alignment: .leading)
                    LearnButtons { main(view) }
                    more(view)
                }
            }
            .padding(RCSpacing.s24)
            .frame(maxWidth: 1000)
            .frame(maxWidth: .infinity)
        } else {
            VStack(spacing: RCSpacing.s24) {
                board(view, width: min(280, max(160, size.height * 0.34)))
                words(view, alignment: .center)
                more(view)
            }
            .padding(.vertical, RCSpacing.screenMargin)
            .frame(maxWidth: .infinity)
        }
    }

    private func board(_ view: LessonCompleteView, width: CGFloat) -> some View {
        VStack(spacing: RCSpacing.s8) {
            RCBoardPicture(
                BoardModel(
                    fen: view.lesson.steps.last?.fen ?? view.lesson.startFen, orientation: view.lesson.orient,
                    lastMove: view.lesson.steps.last.flatMap { BoardMove(uci: $0.uci) }),
                label: LessonWords.finalBoard(view.lesson))
                .frame(width: width)
            Text(verbatim: LessonWords.ending(view.lesson).wrapped).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                .multilineTextAlignment(.center)
        }
    }

    private func words(_ view: LessonCompleteView, alignment: HorizontalAlignment) -> some View {
        VStack(alignment: alignment, spacing: RCSpacing.s12) {
            LearnOverline(view.eyebrow)
            RCStars(view.stars, size: size.height < 620 ? 32 : 44, popsIn: true)
            Text(verbatim: "Lesson complete").rcTextStyle(RCType.emptyPage).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            Text(verbatim: view.sentence).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                .accessibilityIdentifier("lesson-sentence")
            if let best = view.bestLine { Text(verbatim: best).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft) }
            if let milestone = view.milestone { RCTag(milestone, tone: .good, size: .medium) }
            if finish != nil, finish?.saved == nil {
                Text(verbatim: "Saved on this device. We’ll sync it when you’re back online.").rcTextStyle(RCType.ui)
                    .foregroundStyle(RCColor.textSoft)
            }
        }
        .multilineTextAlignment(alignment == .center ? .center : .leading)
        .frame(maxWidth: 480, alignment: alignment == .center ? .center : .leading)
        .padding(.horizontal, isWide ? 0 : RCSpacing.screenMargin)
    }

    /// The one thing to do next.
    @ViewBuilder private func main(_ view: LessonCompleteView) -> some View {
        if let next = view.saved?.next {
            RCButton("Next Lesson: \(next.title)", size: .large, fills: true) {
                capture("learn_lesson_next_clicked")
                navigator.replace(.lesson(slug: next.slug, from: finish?.source ?? .legend))
            }
            .accessibilityIdentifier("lesson-next-lesson")
        } else if view.stars < LessonScore.mostStars {
            RCButton("Replay for 3 Stars", icon: .reload, size: .large, fills: true, action: replay)
                .accessibilityIdentifier("lesson-replay")
        } else {
            RCButton("Back to Legend Lessons", size: .large, fills: true) { back(view) }
        }
    }

    private func more(_ view: LessonCompleteView) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if view.isLast {
                Text(verbatim: "You finished every \(view.lesson.legend.short) lesson.").rcTextStyle(RCType.body)
                    .foregroundStyle(RCColor.textSoft)
                    .frame(maxWidth: .infinity, alignment: isWide ? .leading : .center)
                    .padding(.horizontal, RCSpacing.screenMargin)
            }
            RCRowGroup {
                if view.stars < LessonScore.mostStars, view.saved?.next != nil {
                    RCSettingsRow("Replay for 3 Stars", icon: .reload, action: replay)
                }
                if let playOn = view.lesson.playItOut, access.showsPractice {
                    RCSettingsRow("Play It Out from Move \(playOn.fromMove) vs the Engine", icon: .tabPlay) {
                        capture("learn_lesson_play_it_out_clicked")
                        navigator.openForMember(.legendStart(slug: playOn.positionSlug, entry: .lesson), services, surface: "lesson")
                    }
                }
                if view.saved?.next != nil || view.stars < LessonScore.mostStars {
                    RCSettingsRow("Back to Legend Lessons", icon: .tabLearn) { back(view) }
                }
            }
        }
    }

    @ViewBuilder private func failure(_ error: APIError) -> some View {
        if let reason = error.paywallReason {
            RCEmptyState(
                "Lessons Are for Members", message: "The coach narrates the game, and you find the legend’s moves on the board.",
                art: .entryLesson, primary: .init("See Membership") { navigator.showPaywall(reason) })
        } else if error.code == .notFound {
            RCEmptyState(
                "We Couldn’t Find That Lesson", message: "It may have moved. The legends and their positions are still there.",
                art: .entryLesson, primary: .init("Browse Legends") { navigator.replace(.legends) })
        } else {
            LoadFailure(title: "The Lesson Didn’t Load", message: "Something went wrong on our side. Try again in a moment.")
                .view(error) { await load() }
        }
    }

    // MARK: Actions

    private func replay() {
        capture("learn_lesson_replay_clicked")
        navigator.replace(.lesson(slug: slug, from: finish?.source))
    }

    private func back(_ view: LessonCompleteView) {
        navigator.replace(.legend(slug: view.lesson.legend.slug))
    }

    private func capture(_ event: String) { services.analytics.capture(event, ["lesson": .string(slug)]) }

    private func load() async {
        if finish == nil, let last = LessonFinish.last, last.slug == slug, last.person == services.session.me?.user.ref { finish = last }
        await detail.load(.lesson(slug), from: services.api)
        // Opened by a link without a finished run: the lesson itself.
        if detail.value != nil, view == nil { navigator.replace(.lesson(slug: slug, from: nil)) }
    }

    /// The run was finished without a connection: when it arrives, the next lesson and the milestone appear.
    private func waitForServer() async {
        guard let finish, finish.saved == nil else { return }
        for await result in services.writes.results() {
            if case .sent(let id, let data) = result, id == finish.writeID {
                self.finish?.saved = try? data.decode(LessonSaved.self)
                LessonFinish.last = self.finish
                return
            }
        }
    }
}
