import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// What the page of one legend decides (docs/native/analysis/09 §5.2).
enum LegendView {
    /// A living person is never named in a call to action.
    static func playLabel(short: String, living: Bool, visitor: Visitor) -> String {
        visitor.label(living ? "Play This Position" : "Play as \(short)", to: "Play")
    }

    /// "Lessons with Morphy · 2 of 5"
    static func lessonsLabel(short: String, progress: LessonProgress.Legend?) -> String {
        "Lessons with \(short)" + (progress.map { " · \($0.done) of \($0.total)" } ?? "")
    }

    /// The lesson the button opens: the next one of a member, else the first.
    static func lesson(_ page: LegendPage, progress: LessonProgress.Legend?) -> String? { progress?.nextSlug ?? page.lessons.first?.slug }

    /// The server's row of this legend; nothing when the numbers make no sense.
    static func progress(_ all: LessonProgress?, legend slug: String) -> LessonProgress.Legend? {
        all?.legends.first { $0.legendSlug == slug && $0.total > 0 && (0...$0.total).contains($0.done) }
    }

    /// "White to move · 5+3"
    static func positionLine(_ position: PositionCard) -> String {
        LearnText.line([LearnText.toMove(position.sideToMove), LearnText.clock(position.tc).label])
    }
}

/// LN2: one legend.
struct LegendScreen: View {
    let slug: String
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.screenActive) private var isActive
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var page = Loader<LegendPage>()
    @State private var progress = Loader<LessonProgress>()
    @State private var width: CGFloat = 0

    var body: some View {
        LearnPage(refresh: { await load(reload: true) }) {
            if page.isOffline, page.value != nil { OfflineNote { await load(reload: true) } }
            content
                .padding(RCSpacing.screenMargin)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .catalogTask(slug, access.catalogVersion, access.visitor) { await load() }
        // Back from a lesson: its result is in the count.
        .onChange(of: isActive) { if isActive { Task { await loadProgress() } } }
        .onAppear { services.analytics.capture("legend_viewed", ["legend": .string(slug)]) }
    }

    private var access: LearnAccess { LearnAccess(session: services.session) }

    @ViewBuilder private var content: some View {
        if let legend = page.value {
            if width >= 760, !textSize.isAccessibilitySize {
                HStack(alignment: .top, spacing: RCSpacing.s32) {
                    hero(legend).frame(width: min(380, width * 0.4))
                    cards(legend)
                }
                .frame(maxWidth: 1080, alignment: .leading)
                .frame(maxWidth: .infinity)
            } else {
                VStack(alignment: .leading, spacing: RCSpacing.s24) {
                    hero(legend)
                    cards(legend)
                }
            }
        } else if let error = page.error {
            if error.code == .notFound {
                RCEmptyState(
                    "Legend not found",
                    message: "This link may be old, or the legend is not in the catalogue. The other legends are still there.",
                    art: .entryLegend, primary: .init("Back to Legends") { navigator.popToRoot() })
            } else {
                LoadFailure(title: "Failed to fetch the legend", message: "The catalogue server didn’t answer. Your connection looks fine.")
                    .view(error) { await load(reload: true) }
            }
        } else {
            RCSkeletonGroup {
                HStack(spacing: RCSpacing.s16) {
                    RCSkeleton(width: RCSize.avatarXL, height: RCSize.avatarXL, isCircle: true)
                    RCSkeleton(width: 180, height: 34)
                }
                RCSkeleton(width: 240, height: 12)
                RCSkeleton(height: 72)
                RCSkeleton(height: RCSize.buttonLarge)
                RCSkeleton(height: 220)
            }
        }
    }

    // MARK: Hero

    private func hero(_ legend: LegendPage) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            LegendHead(legend: legend)
            if let bio = legend.bio?.trimmed, !bio.isEmpty {
                Text(verbatim: bio).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                    .frame(maxWidth: 640, alignment: .leading)
            }
            actions(legend)
            RCFlow {
                RCTag(LearnText.count(legend.card.positionsCount, "position"))
                if legend.card.lessonsCount > 0, access.showsPractice { RCTag(LearnText.count(legend.card.lessonsCount, "lesson")) }
                if !legend.themes.isEmpty { RCTag("Themes: " + legend.themes.map(LearnText.theme).joined(separator: " · ")) }
            }
        }
    }

    @ViewBuilder private func actions(_ legend: LegendPage) -> some View {
        let row = LegendView.progress(progress.value, legend: slug)
        VStack(spacing: RCSpacing.s8) {
            if let position = legend.card.playSlug, access.showsPractice {
                RCButton(
                    LegendView.playLabel(short: legend.short, living: legend.card.living, visitor: access.visitor), icon: .tabPlay,
                    size: .large, fills: true
                ) { play(position) }
                .accessibilityIdentifier("legend-play")
            }
            if let lesson = LegendView.lesson(legend, progress: row), !legend.lessons.isEmpty, access.showsPractice {
                RCButton(
                    LegendView.lessonsLabel(short: legend.short, progress: access.visitor == .member ? row : nil), icon: .lessonStep,
                    kind: .secondary, size: .large, fills: true
                ) { openLesson(lesson) }
                .accessibilityIdentifier("legend-lessons")
            }
        }
        .frame(maxWidth: RCSize.readableMaxWidth)
    }

    // MARK: Cards

    @ViewBuilder private func cards(_ legend: LegendPage) -> some View {
        let lessons = access.showsPractice ? legend.lessons : []
        VStack(alignment: .leading, spacing: RCSpacing.cardGap) {
            if !lessons.isEmpty {
                RCCard("Famous games", padding: .none) {
                    RCStack {
                        ForEach(lessons) { lesson in
                            Button { openLesson(lesson.slug) } label: { LessonRow(lesson: lesson, stars: stars(lesson.slug)) }
                                .buttonStyle(LearnRowStyle())
                                .accessibilityIdentifier("lesson-\(lesson.slug)")
                        }
                    }
                }
            }
            if !legend.positions.isEmpty {
                RCCard("Positions to play", padding: .none) {
                    RCStack {
                        ForEach(legend.positions) { positionRow($0) }
                    }
                }
            }
            if lessons.isEmpty, legend.positions.isEmpty {
                RCCard {
                    RCEmptyState(
                        "Nothing to play yet", message: "Positions from \(legend.short)’s games are being prepared. Other legends have some ready.",
                        style: .card, primary: .init("Browse Legends") { navigator.popToRoot() })
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func positionRow(_ row: LegendPage.Position) -> some View {
        let slug = row.position.slug
        return PlayablePositionRow(
            position: row.position, title: row.title, line: LegendView.positionLine(row.position), canPlay: access.showsPractice,
            open: { navigator.push(.legendPosition(slug: slug)) }, play: { play(slug) })
    }

    private func stars(_ lesson: String) -> Int? {
        guard access.visitor == .member else { return nil }
        let known = LegendView.progress(progress.value, legend: slug)?.lessons.first { $0.slug == lesson }
        return known.flatMap { $0.bestStars > 0 ? $0.bestStars : nil }
    }

    // MARK: Actions

    private func play(_ position: String) {
        services.analytics.capture("legend_cta_clicked", ["legend": .string(slug), "target": .string("play")])
        navigator.openForMember(.legendStart(slug: position, entry: .legend), services, surface: "legend")
    }

    private func openLesson(_ lesson: String) {
        services.analytics.capture("legend_cta_clicked", ["legend": .string(slug), "target": .string("lesson")])
        navigator.openForMember(.lesson(slug: lesson, from: .legend), services, surface: "lesson")
    }

    private func load(reload: Bool = false) async {
        await page.load(.legend(slug, version: access.catalogVersion), from: services.api, reload: reload)
        await loadProgress()
    }

    /// Only a note on two buttons: when it fails, they show nothing instead.
    private func loadProgress() async {
        guard access.visitor == .member, access.showsPractice, page.value?.lessons.isEmpty == false else { return }
        await progress.load(.lessonProgress(legend: slug), from: services.api)
    }
}

/// The picture, the name and the facts of a legend.
struct LegendHead: View {
    let legend: LegendPage
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            let layout =
                textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(spacing: RCSpacing.s16))
            layout {
                LegendPortrait(name: legend.card.name, url: legend.card.portrait?.url256, size: RCSize.avatarXL)
                Text(verbatim: legend.card.name).rcTextStyle(RCType.title).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            // A line never begins with the dot.
            Text(verbatim: LearnText.legendFacts(legend).replacing(" · ", with: "\u{A0}· ")).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            // The licence asks for it wherever the portrait is shown large.
            if let credit = legend.card.portrait?.credit.trimmed, !credit.isEmpty {
                Text(verbatim: "Portrait: \(credit)").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
        }
    }
}

/// A narrated game of a legend.
struct LessonRow: View {
    let lesson: LegendPage.Lesson
    /// The best result of a member.
    let stars: Int?

    var body: some View {
        HStack(spacing: RCSpacing.s12) {
            RCMiniBoard(fen: lesson.fen, orientation: lesson.orient)
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: lesson.title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                Text(verbatim: lesson.sub).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                if let stars { RCStars(stars, size: 12).padding(.top, RCSpacing.s2) }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            RCRowArrow()
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.sheetGap)
        .frame(minHeight: 76)
    }
}

/// A position that opens its page, with its own Play button.
struct PlayablePositionRow: View {
    let position: PositionCard
    let title: String
    let line: String
    let canPlay: Bool
    let open: @MainActor () -> Void
    let play: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout =
            textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        layout {
            Button(action: open) {
                HStack(spacing: RCSpacing.s12) {
                    RCMiniBoard(fen: position.fen, orientation: position.heroSide)
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Text(verbatim: title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                        Text(verbatim: line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.leading, RCSpacing.screenMargin)
                .padding(.trailing, RCSpacing.s12)
                .padding(.vertical, RCSpacing.sheetGap)
                .frame(minHeight: 76)
            }
            .buttonStyle(LearnRowStyle())
            .accessibilityHint("Opens the position")
            .accessibilityIdentifier("position-\(position.slug)")
            if canPlay {
                RCButton("Play", kind: .secondary, action: play)
                    .accessibilityLabel("Play \(title)")
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.bottom, textSize.isAccessibilitySize ? RCSpacing.s12 : 0)
            }
        }
    }
}
