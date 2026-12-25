import RCData
import RCDesign
import SwiftUI

/// The words of the guide "Learning from the legends" (docs/native/analysis/09 §5.5).
enum LegendsGuide {
    struct Step: Identifiable {
        let number: String
        let title: String
        let text: String
        var id: String { number }
    }

    struct Era: Identifiable {
        let key: LegendCard.Era
        let period: String
        let idea: String
        /// The short names of the legends in the catalogue.
        let names: [String]
        var id: LegendCard.Era { key }
    }

    static let steps = [
        Step(number: "01", title: "Watch", text: "The coach narrates the game move by move."),
        Step(number: "02", title: "Guess", text: "At the key moments the lesson stops and you find the move."),
        Step(number: "03", title: "Play it out", text: "Continue from the legend’s position against the engine."),
    ]

    private static let ideas: [(LegendCard.Era, String, String)] = [
        (.romantic, "1850s", "Attack first, count later"),
        (.classical, "1920s", "Simplify into won endgames"),
        (.soviet, "1950s", "Preparation and the initiative"),
        (.modern, "1970s–", "Precision and dynamic play"),
    ]

    static func eras(_ legends: [LegendCard]) -> [Era] {
        ideas.map { key, period, idea in
            Era(
                key: key, period: period, idea: idea,
                names: legends.filter { $0.eraKey == key }.map { LearnText.shortName($0.name) })
        }
    }

    /// "Start with these five games"
    static func heading(_ count: Int) -> String {
        if count == 1 { return "Start with this game" }
        let words = ["no", "one", "two", "three", "four", "five"]
        return "Start with these \(words.indices.contains(count) ? words[count] : String(count)) games"
    }

    /// "Start with the Opera Game"
    static func start(_ lesson: LessonBrief) -> String {
        lesson.title.hasPrefix("The ") ? "Start with the \(lesson.title.dropFirst(4))" : "Start with \(lesson.title)"
    }

    /// "Morphy · The Opera Game, 1858"
    static func row(_ lesson: LessonBrief) -> String { "\(lesson.legendShort) · \(lesson.title), \(lesson.year)" }
}

struct LegendsGuideRoute: View {
    @Environment(\.navigator) private var navigator
    var body: some View { LegendsGuideSection { navigator.push(.legends) } }
}

/// LN5: how to learn from the legends' games, and the first lessons to take.
struct LegendsGuideSection: View {
    let openLegends: @MainActor () -> Void
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var legends = Loader<[LegendCard]>()
    @State private var lessons = Loader<LessonCatalog>()

    init(openLegends: @escaping @MainActor () -> Void) { self.openLegends = openLegends }

    private var access: LearnAccess { LearnAccess(session: services.session) }

    /// The lessons to start with. Empty when none is published or this person cannot have them: the guide says nothing
    /// about them then.
    private var path: [LessonBrief] { access.showsPractice ? lessons.value?.path ?? [] : [] }

    var body: some View {
        LearnPage(refresh: { await load(reload: true) }) {
            if legends.isOffline || lessons.isOffline { OfflineNote { await load(reload: true) } }
            VStack(alignment: .leading, spacing: RCSpacing.s24) {
                LearnHeader("How to learn from the games that shaped chess", overline: "Guide · Learning from the legends")
                if !path.isEmpty { steps }
                eras
                if !path.isEmpty { pathCard }
                actions
            }
            .frame(maxWidth: 960, alignment: .leading)
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: .infinity)
        }
        .catalogTask(access.catalogVersion) { await load() }
        .onAppear { services.analytics.capture("guide_viewed", ["guide": "legends"]) }
    }

    private var steps: some View {
        RCCard(padding: .none) {
            RCStack {
                ForEach(LegendsGuide.steps) { step in
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s16) {
                        Text(verbatim: step.number).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: RCSpacing.s2) {
                            Text(verbatim: step.title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                            Text(verbatim: step.text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(RCSpacing.cardPadding)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var eras: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "Four eras, four ideas").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            LearnGrid(minimum: 300, limit: 2) {
                ForEach(LegendsGuide.eras(legends.value ?? [])) { era in
                    RCCard {
                        VStack(alignment: .leading, spacing: RCSpacing.s6) {
                            LearnOverline(LearnText.line([LearnText.era(era.key), era.period]))
                            Text(verbatim: era.idea).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                            if legends.value != nil {
                                Text(verbatim: era.names.isEmpty ? "No legends in the catalogue yet" : era.names.joined(separator: ", "))
                                    .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                            } else if legends.isLoading {
                                RCSkeleton(width: 140, height: 12)
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var pathCard: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: LegendsGuide.heading(path.count)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: "Each one teaches one idea you can use in your next game. Play them in order.")
                    .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            RCCard(padding: .none) {
                RCStack {
                    ForEach(path) { lesson in
                        Button { open(lesson) } label: {
                            HStack(spacing: RCSpacing.s12) {
                                RCAvatarView(lesson.legendName, size: 40, look: .ink).accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                                    Text(verbatim: LegendsGuide.row(lesson)).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                                    Text(verbatim: lesson.idea.curly).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                                }
                                .multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                RCRowArrow()
                            }
                            .padding(.horizontal, RCSpacing.cardPadding)
                            .padding(.vertical, RCSpacing.s12)
                        }
                        .buttonStyle(LearnRowStyle())
                        .accessibilityIdentifier("guide-lesson-\(lesson.slug)")
                    }
                }
            }
        }
    }

    private var actions: some View {
        LearnButtons {
            if let first = path.first {
                RCButton(LegendsGuide.start(first), size: .large, fills: true) { open(first) }
                    .accessibilityIdentifier("guide-start")
            }
            RCButton(
                "Browse All Legends", kind: path.isEmpty ? .primary : .secondary, size: .large, fills: textSize.isAccessibilitySize
            ) {
                capture("catalogue")
                openLegends()
            }
        }
    }

    /// A member plays the lesson. Everyone else meets its legend first.
    private func open(_ lesson: LessonBrief) {
        capture("lesson")
        if access.visitor == .member {
            navigator.push(.lesson(slug: lesson.slug, from: .guide))
        } else {
            navigator.push(.legend(slug: lesson.legendSlug))
        }
    }

    private func capture(_ target: String) {
        services.analytics.capture("guide_cta_clicked", ["guide": "legends", "target": .string(target)])
    }

    private func load(reload: Bool = false) async {
        async let first: Void = legends.load(.legends(version: access.catalogVersion), from: services.api, reload: reload)
        async let second: Void = lessons.load(.lessons(version: access.catalogVersion), from: services.api, reload: reload)
        _ = await (first, second)
    }
}
