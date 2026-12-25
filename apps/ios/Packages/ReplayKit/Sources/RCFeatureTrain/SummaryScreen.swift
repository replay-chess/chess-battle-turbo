import Observation
import RCData
import RCDesign
import SwiftUI

/// What a session did, and what comes next (07 §10).
@MainActor @Observable
final class SummaryModel {
    let summary: ScreenLoad<SessionSummary>
    /// Answers given on this phone.
    let graded: Int
    /// Five looks later the server still had not counted all of them.
    private(set) var gaveUp = false
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let pause: Duration

    init(_ services: AppServices, ref: String, graded: Int, pause: Duration = .seconds(1)) {
        self.services = services
        self.graded = graded
        self.pause = pause
        summary = ScreenLoad(services.api) { .sessionSummary(ref) }
    }

    var isSaving: Bool { (summary.value?.graded ?? graded) < graded }

    /// "Saving your results…" until the server has counted every answer.
    var savingText: String? {
        guard isSaving else { return nil }
        return gaveUp ? "Some results are still syncing." : "Saving your results…"
    }

    func load() async {
        await summary.load()
        guard isSaving, summary.value != nil else { return }
        await services.outbox.flush()
        for _ in 0..<5 {
            guard (try? await Task.sleep(for: pause)) != nil else { return }
            await summary.load(fresh: true)
            guard isSaving else { return }
        }
        gaveUp = true
    }

    /// Nothing was answered: there is nothing to sum up.
    var isNothing: Bool { summary.value.map { $0.graded == 0 && $0.stats.skipped == 0 && graded == 0 } ?? false }

    static func tiles(_ summary: SessionSummary) -> [(value: String, label: String)] {
        let stats = summary.stats
        var tiles = [
            ("\(stats.solved) / \(stats.total)", "Solved"), ("\(stats.firstTry)", "First try"),
            ("\(stats.withHint)", summary.variant == .perfect ? "Hints" : "With a hint"),
        ]
        if stats.skipped > 0 { tiles.append(("\(stats.skipped)", "Skipped")) }
        return tiles
    }

    /// The length of a grade's bar: a lonely one does not fill the card.
    static func share(_ row: SessionSummary.GradeCount, in rows: [SessionSummary.GradeCount]) -> Double {
        Double(row.n) / Double(max(3, rows.map(\.n).max() ?? 0)) * 0.9
    }
}

struct SummaryScreen: View {
    @State private var model: SummaryModel
    @State private var width: CGFloat = 0
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ services: AppServices, ref: String, graded: Int) { _model = State(initialValue: SummaryModel(services, ref: ref, graded: graded)) }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                Group {
                    if let summary = model.summary.value {
                        content(summary)
                    } else if let failure = LoadFailure(model.summary, "this summary") {
                        RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) {
                            await model.summary.load(fresh: true)
                        }
                        RCButton("Back to Train", kind: .text) { navigator.popToRoot() }.frame(maxWidth: .infinity)
                    } else {
                        SummarySkeleton()
                    }
                }
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s16)
                .frame(maxWidth: isWide ? 1000 : 620)
                .frame(maxWidth: .infinity)
            }
            if let summary = model.summary.value, isPinned { BottomBar { next(summary) } }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .topBarBack(label: "Train") { navigator.popToRoot() }
        .topBarTitle("Session Summary")
        .task { await model.load() }
        .onChange(of: model.isNothing) { _, isNothing in if isNothing { navigator.popToRoot() } }
        .onChange(of: model.summary.value?.ref) { _, ref in
            if ref != nil, model.summary.value?.variant == .perfect { services.haptics.play(.achievement) }
        }
    }

    private var isWide: Bool { width >= 700 }
    /// Very large buttons would leave no room for the page: they go to its end.
    private var isPinned: Bool { !isWide && !textSize.isAccessibilitySize }

    @ViewBuilder private func content(_ summary: SessionSummary) -> some View {
        if isWide {
            HStack(alignment: .top, spacing: RCSpacing.s32) {
                VStack(alignment: .leading, spacing: RCSpacing.s20) {
                    head(summary)
                    next(summary)
                }
                .frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: RCSpacing.s20) {
                    grades(summary)
                    themes(summary)
                }
                .frame(maxWidth: .infinity)
            }
        } else {
            VStack(alignment: .leading, spacing: RCSpacing.s20) {
                head(summary)
                grades(summary)
                themes(summary)
                if !isPinned { next(summary) }
            }
        }
    }

    @ViewBuilder private func head(_ summary: SessionSummary) -> some View {
        let art = summary.variant == .perfect ? RCArt.sessionPerfect : .sessionDone
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            if art.isAvailable {
                art.image.resizable().scaledToFit().frame(width: art.size, height: art.size).frame(maxWidth: .infinity).accessibilityHidden(true)
            }
            Text(verbatim: summary.eyebrow).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
            Text(verbatim: summary.title).rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("summary-title")
            Text(verbatim: summary.subtitle).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if let text = model.savingText { Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
            if let milestone = summary.milestone { RCTag(milestone.label, tone: .good, size: .tint, icon: .star) }
        }
        RCFlow(spacing: RCSpacing.s20, rowSpacing: RCSpacing.s12) {
            ForEach(SummaryModel.tiles(summary), id: \.label) { tile in
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: tile.value).rcTextStyle(RCType.statNumber).foregroundStyle(RCColor.text).lineLimit(1).fixedSize()
                    Text(verbatim: tile.label).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                }
                .accessibilityElement(children: .combine)
            }
        }
        if let rating = summary.rating {
            Text(verbatim: "Puzzle rating \(rating.value)\(rating.delta == 0 ? "" : rating.delta > 0 ? " · +\(rating.delta)" : " · −\(-rating.delta)")")
                .rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
        }
    }

    private func grades(_ summary: SessionSummary) -> some View {
        RCCard("How you graded them · next review") {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                ForEach(summary.grades, id: \.grade) { row in
                    let next = row.n == 0 ? "—" : row.intervalLabel
                    Group {
                        if textSize.isAccessibilitySize {
                            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                                name(row)
                                Text(verbatim: "\(row.n) · \(next)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                                bar(row, summary)
                            }
                        } else {
                            HStack(spacing: RCSpacing.s12) {
                                name(row).frame(minWidth: 48, alignment: .leading)
                                bar(row, summary)
                                Text(verbatim: "\(row.n)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.text)
                                Text(verbatim: next).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).frame(minWidth: 72, alignment: .trailing)
                            }
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(GradeBar.title(row.grade)): \(row.n)\(row.n == 0 ? "" : ", next review \(row.intervalLabel)")")
                }
                Text("Again brings a position back today; Easy pushes it out more than a week.")
                    .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
        }
    }

    private func name(_ row: SessionSummary.GradeCount) -> some View {
        Text(verbatim: GradeBar.title(row.grade)).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
    }

    private func bar(_ row: SessionSummary.GradeCount, _ summary: SessionSummary) -> some View {
        GeometryReader { proxy in
            Rectangle().fill(row.grade == .again ? RCColor.warn : RCColor.accent)
                .frame(width: proxy.size.width * SummaryModel.share(row, in: summary.grades))
        }
        .frame(height: 10)
    }

    @ViewBuilder private func themes(_ summary: SessionSummary) -> some View {
        if !summary.themes.isEmpty {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                SectionLabel("Themes covered")
                RCFlow(spacing: RCSpacing.s6) {
                    ForEach(summary.themes, id: \.key) { RCTag("\($0.label) · \($0.n)", size: .metric) }
                }
            }
        }
    }

    @ViewBuilder private func next(_ summary: SessionSummary) -> some View {
        if let lesson = summary.next.lesson {
            RCButton("\(lesson.title) · \(lesson.minutes) min", icon: .tabLearn, size: .large, fills: true) { open(lesson.href, "lesson") }
        }
        RCButton("Continue With Puzzles", icon: .puzzles, kind: summary.next.lesson == nil ? .primary : .secondary, size: .large, fills: true) {
            open(summary.next.puzzles.href, "puzzles")
        }
        .accessibilityHint(summary.next.puzzles.note)
        RCButton("Back to Train", kind: .text) {
            services.analytics.capture("train_summary_next_clicked", ["target": "train"])
            navigator.popToRoot()
        }
        .accessibilityIdentifier("summary-back")
    }

    /// In place of the summary, so that Back leads to Train.
    private func open(_ href: String, _ target: String) {
        services.analytics.capture("train_summary_next_clicked", ["target": .string(target)])
        navigator.pop()
        navigator.open(path: href)
    }
}

private struct SummarySkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s20) {
                RCSkeleton(width: 200, height: 10)
                RCSkeleton(width: 240, height: 32)
                RCSkeleton(height: 14)
                HStack(spacing: RCSpacing.s8) { ForEach(0..<3, id: \.self) { _ in RCSkeleton(height: 56) } }
                RCSkeleton(height: 180)
            }
        }
    }
}
