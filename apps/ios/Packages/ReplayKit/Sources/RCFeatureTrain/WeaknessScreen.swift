import RCBoard
import RCData
import RCDesign
import SwiftUI

/// What costs the member points compared with players of their rating, and drills for it (07 §11).
struct WeaknessScreen: View {
    @State private var model: WeaknessModel
    @State private var width: CGFloat = 0
    @State private var drill: WeaknessProfile.Row?
    @State private var started: String?
    /// The pattern of a link: its sheet opens when the profile is there.
    @State private var wanted: String?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var phase

    init(_ services: AppServices, drill: String?) {
        _model = State(initialValue: WeaknessModel(services))
        _wanted = State(initialValue: drill)
    }

    var body: some View {
        ScrollView {
            content
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.top, RCSpacing.s8)
                .padding(.bottom, RCSpacing.s24)
                .frame(maxWidth: isWide ? 1080 : 620)
                .frame(maxWidth: .infinity)
        }
        .refreshable { await model.profile.load(fresh: true) }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .topBarTitle("Weakness Profile")
        .topBarTrailing { RCIconButton(.info, label: "How this is calculated", kind: .ghost) { navigator.push(.howWeGrade) } }
        .follows(model.profile)
        .task {
            model.say = { text, isError in toasts?.show(text, kind: isError ? .error : .info) }
            await model.listen()
        }
        .onChange(of: model.profile.value) { old, new in
            guard let new else { return }
            if let text = WeaknessText.announcement(from: old?.progress?.pct, to: new.progress?.pct ?? 0), old != nil {
                AccessibilityNotification.Announcement(text).post()
            }
            openWanted(new)
            Task { await model.changed(from: old, to: new) }
        }
        .task(id: needsPolling) { if needsPolling { await model.poll() } }
        .rcSheet(item: $drill, title: "Drill", onClosed: { if let ref = started { navigator.push(.trainSession(.resume(ref))) } }) { row in
            DrillSheet(row: row, rating: model.profile.value?.rating, model: model) { ref in
                started = ref
                drill = nil
            }
        }
    }

    private var isWide: Bool { width >= 700 }

    private var needsPolling: Bool {
        guard let value = model.profile.value else { return false }
        return isActive && phase == .active && (value.status == .computing || value.updating != nil)
    }

    private func openWanted(_ profile: WeaknessProfile) {
        guard let key = wanted, profile.status == .ready else { return }
        wanted = nil
        if let row = (profile.top + profile.more).first(where: { $0.pattern == key || $0.slug == key }) { open(row) }
    }

    private func open(_ row: WeaknessProfile.Row) {
        started = nil
        drill = row
    }

    @ViewBuilder private var content: some View {
        if let reason = model.profile.error?.paywallReason {
            GateContent(place: .weakness, reason: reason)
        } else if let profile = model.profile.value {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                if model.profile.isOffline { RCOfflineChip(isOffline: true) }
                switch profile.status {
                case .insufficient: InsufficientView(profile: profile, model: model).trainColumn()
                case .computing: ComputingView(profile: profile).trainColumn()
                case .failed: FailedView(profile: profile, model: model).trainColumn()
                case .ready where model.justReady: JustReadyView(profile: profile) { Task { await model.showResult() } }.trainColumn()
                case .ready, .unknown: ReadyView(profile: profile, isWide: isWide, drill: open)
                }
            }
        } else if let failure = LoadFailure(model.profile, "your weakness profile") {
            RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) {
                await model.profile.load(fresh: true)
            }
        } else {
            RCSkeletonGroup {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    RCSkeleton(width: 200, height: 10)
                    RCSkeleton(height: 56)
                    ForEach(0..<5, id: \.self) { _ in RCSkeleton(height: 72) }
                }
            }
            .trainColumn()
        }
    }
}

// MARK: - Not enough games

struct InsufficientView: View {
    let profile: WeaknessProfile
    let model: WeaknessModel
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        let analysed = min(profile.games.analysed, WeaknessText.shown)
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            if let offer = WeaknessText.bulletOffer(profile) {
                RCCard(padding: .compact) {
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        Text(verbatim: offer).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text)
                        RCButton("Include Bullet Games", kind: .secondary) { Task { await model.includeBullet() } }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if RCArt.emptyWeakness.isAvailable {
                RCArt.emptyWeakness.image.resizable().scaledToFit().frame(width: RCArt.emptyWeakness.size, height: RCArt.emptyWeakness.size)
                    .frame(maxWidth: .infinity).accessibilityHidden(true)
            }
            RCTag("Preliminary", tone: .warn, size: .medium)
            Text(verbatim: WeaknessText.insufficientTitle(profile.games)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                RCProgressBar(Double(analysed) / Double(WeaknessText.shown), height: 8, label: "Games analysed")
                Text(verbatim: "\(analysed) / \(WeaknessText.shown) games analysed").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(analysed) of \(WeaknessText.shown) games analysed")
            let isLinked = services.session.me?.accounts?.isEmpty == false
            RCButton(isLinked ? "Check for New Games" : "Import From Chess.com or Lichess", icon: .download, size: .large, fills: true) { navigator.push(.settings(.connected)) }
            if profile.games.inScope < WeaknessText.shown {
                let left = WeaknessText.shown - profile.games.inScope
                RCButton("Or Play \(left) More \(TrainText.plural(left, "Game")) Here", kind: .secondary, size: .large, fills: true) { navigator.push(.play()) }
            }
            SectionLabel("What we can see so far")
            if profile.preliminary.isEmpty {
                RCEmptyState("Nothing Yet", message: "Patterns show after \(profile.games.preliminaryFrom) analysed games.", style: .card)
            } else {
                RCCard(padding: .none) {
                    RCStack {
                        ForEach(profile.preliminary.prefix(3), id: \.pattern) { item in
                            RCRow(item.label, subtitle: "Seen in \(item.seenIn) of \(item.of) games") { EmptyView() } trailing: { RCTag("Preliminary", tone: .warn) }
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                Text("Under 20 games a pattern can be chance.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                RCButton("How This Is Calculated", kind: .text) { navigator.push(.howWeGrade) }.padding(.leading, -RCSpacing.s4)
            }
        }
    }
}

// MARK: - Building

struct ComputingView: View {
    let profile: WeaknessProfile

    var body: some View {
        let progress = profile.progress
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                SectionLabel("Building your profile")
                Text(verbatim: WeaknessText.computingTitle(profile)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                if let note = WeaknessText.computingNote(profile) { Text(verbatim: note).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
            }
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                RCProgressBar(Double(progress?.pct ?? 0) / 100, height: 8, label: "Profile")
                Text(verbatim: "\(progress?.pct ?? 0)% · \(WeaknessText.eta(progress?.etaSec))").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
            if progress?.stalled == true {
                Text("Taking longer than usual. We’ll keep going in the background.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.warn)
            }
            Text("You can leave this page. We’ll show a dot on Train when it’s ready.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if let steps = progress?.steps, !steps.isEmpty {
                RCCard(padding: .none) {
                    RCStack {
                        ForEach(steps, id: \.key) { step in
                            HStack(spacing: RCSpacing.s12) {
                                switch step.state {
                                case .done: RCIcon.statusGood.scaled(size: RCSize.iconControlBar).foregroundStyle(RCColor.good)
                                case .run: RCSpinner(size: RCSize.iconControlBar)
                                case .wait, .unknown: RCIcon.timeLeft.scaled(size: RCSize.iconControlBar).foregroundStyle(RCColor.textMuted)
                                }
                                Text(verbatim: step.label).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text).frame(maxWidth: .infinity, alignment: .leading)
                                Text(verbatim: WeaknessText.step(step.state)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                            }
                            .padding(.horizontal, RCSpacing.cardPaddingCompact)
                            .frame(minHeight: RCSize.rowSettings)
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
        }
    }
}

struct JustReadyView: View {
    let profile: WeaknessProfile
    let show: @MainActor () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            RCTag("Ready", tone: .good, size: .medium, icon: .statusGood)
            Text("Your profile is ready").rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            if let headline = profile.headline { Text(verbatim: headline.short).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
            RCButton("See Your Weakness Profile", size: .large, fills: true, action: show)
        }
    }
}

struct FailedView: View {
    let profile: WeaknessProfile
    let model: WeaknessModel

    var body: some View {
        if profile.failure?.retryable == false {
            RCEmptyState(
                "Profile updates are paused",
                message: "We’re not building new profiles for a short while. Your games and Mistake Bank are fine. Check back later today.", icon: .timeLeft)
        } else {
            VStack(spacing: RCSpacing.s12) {
                RCEmptyState(
                    "We couldn’t build your profile",
                    message: "Something went wrong while comparing your games. Your games and Mistake Bank are fine."
                        + (model.failures > 1 ? "\n\nIf this keeps happening, contact hello@playchess.tech." : ""),
                    art: .error500, primary: .init("Retry", icon: .retry, isLoading: model.isAsking) { Task { await model.retry() } })
                if let end = model.pausedUntil { PauseLine(text: "Your profile was asked for recently.", end: end) }
            }
        }
    }
}

// MARK: - Ready

private struct ReadyView: View {
    let profile: WeaknessProfile
    let isWide: Bool
    let drill: (WeaknessProfile.Row) -> Void
    @State private var open: String?
    @State private var showsMore = false
    @State private var isTouched = false

    var body: some View {
        if isWide {
            HStack(alignment: .top, spacing: RCSpacing.s24) {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    head
                    list
                }
                .frame(maxWidth: .infinity)
                breakdown.frame(maxWidth: .infinity)
            }
        } else {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                head
                list
                breakdown
            }
        }
    }

    private var head: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            SectionLabel(profile.scopeLabelShort)
            if let headline = profile.headline {
                Text(verbatim: headline.short).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("weakness-headline")
            }
            RCFlow(spacing: RCSpacing.s6) {
                if profile.headline?.verified == true { RCTag("Verified", tone: .good, icon: .statusGood) }
                if let updating = profile.updating { RCTag(WeaknessText.updating(updating), icon: .reload) }
            }
        }
    }

    private var rows: [WeaknessProfile.Row] { profile.top + (showsMore ? profile.more : []) }
    private var openRow: String? { isTouched ? open : profile.top.first?.pattern }

    private var list: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            SectionLabel(WeaknessText.listLabel(profile))
            let scale = WeaknessText.scale(rows)
            RCCard(padding: .none) {
                RCStack {
                    ForEach(rows) { row in
                        PatternRow(row: row, scale: scale, hasBand: profile.listMode == .versusBand, bandLabel: profile.band?.label, isOpen: openRow == row.pattern) {
                            let isOpen = openRow == row.pattern
                            isTouched = true
                            open = isOpen ? nil : row.pattern
                        } drill: { drill(row) }
                    }
                }
            }
            if profile.listMode == .versusBand, let band = profile.band {
                HStack(spacing: RCSpacing.s16) {
                    LegendDot(color: RCColor.accent, text: "You")
                    LegendDot(color: RCColor.textMuted, text: "Players rated \(band.label)")
                }
            }
            if let more = WeaknessText.more(profile) {
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                    Text(verbatim: more).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, alignment: .leading)
                    RCButton(showsMore ? "Show Fewer" : "See All", kind: .text) { showsMore.toggle() }
                }
            }
        }
    }

    @ViewBuilder private var breakdown: some View {
        if let breakdown = profile.breakdown { BreakdownCard(breakdown: breakdown, band: profile.band?.label) }
    }
}

struct LegendDot: View {
    let color: Color
    let text: String

    var body: some View {
        HStack(spacing: RCSpacing.s6) {
            Rectangle().fill(color).frame(width: 10, height: 10)
            Text(verbatim: text).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
        .accessibilityHidden(true)
    }
}

private struct PatternRow: View {
    let row: WeaknessProfile.Row
    let scale: Double
    let hasBand: Bool
    let bandLabel: String?
    let isOpen: Bool
    let toggle: @MainActor () -> Void
    let drill: @MainActor () -> Void
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: toggle) { closed }
                .buttonStyle(.rcCard)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(WeaknessText.spoken(row, hasBand: hasBand))
                .accessibilityValue(isOpen ? "Open" : "Closed")
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("pattern-\(row.rank)")
            if isOpen { details }
        }
    }

    /// Name and trend, how often against players of the same rating, the arrow. Very large text puts them in a column.
    private var closed: some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(alignment: .center, spacing: RCSpacing.s12))
        return layout {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                Text(verbatim: "\(row.rank)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textMuted)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: row.label).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                    Text(verbatim: row.trendLabel).rcTextStyle(RCType.caption)
                        .foregroundStyle(row.trend == .worse ? RCColor.bad : row.trend == .better ? RCColor.good : RCColor.textSoft)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            VStack(alignment: .trailing, spacing: RCSpacing.s4) {
                bar(row.you, RCColor.accent)
                if hasBand, let band = row.band { bar(band, RCColor.textMuted) }
                if row.unit == .per100UnderOneMinute { Text("under 1 min").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft) }
            }
            RCIcon.disclosure.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textMuted).rotationEffect(.degrees(isOpen ? 180 : 0))
        }
        .multilineTextAlignment(.leading)
        .padding(RCSpacing.cardPaddingCompact)
    }

    private func bar(_ value: Double, _ color: Color) -> some View {
        HStack(spacing: RCSpacing.s8) {
            Rectangle().fill(color).frame(width: max(2, 64 * min(1, value / scale)), height: 5).frame(width: 64, alignment: .leading)
            Text(verbatim: WeaknessText.number(value)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).frame(minWidth: 32, alignment: .trailing)
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(alignment: .top, spacing: RCSpacing.s12))
            layout {
                if let example = row.example {
                    RCMiniBoard(fen: example.fen, orientation: example.orient, size: 96, label: "An example from your games")
                }
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: row.where).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButton(WeaknessText.drill(row), icon: .weaknessDrill, action: drill).accessibilityIdentifier("weakness-drill")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let lesson = row.lesson {
                RCButton("Legend Lesson: \(lesson.title)", icon: .tabLearn, kind: .text) { navigator.push(.lesson(slug: lesson.slug, from: .weakness)) }
            }
        }
        .padding(.horizontal, RCSpacing.cardPaddingCompact)
        .padding(.bottom, RCSpacing.cardPaddingCompact)
    }
}

private struct BreakdownCard: View {
    enum Tab: Hashable { case phase, clock, openings, strengths }
    let breakdown: WeaknessProfile.Breakdown
    let band: String?
    @State private var tab = Tab.phase
    @Environment(\.dynamicTypeSize) private var textSize

    /// Words before numbers in a row; under each other when the text is very large.
    private var pair: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s12))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            SectionLabel("Breakdown")
            RCCard(padding: .none) {
                VStack(alignment: .leading, spacing: 0) {
                    ScrollView(.horizontal) {
                        RCTabs(tabs, selection: $tab, style: .overline) { tab in
                            switch tab {
                            case .phase: "By phase"
                            case .clock: "Clock"
                            case .openings: "Openings"
                            case .strengths: "Strengths"
                            }
                        }
                    }
                    .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    // The tabs' own line ends with the last tab.
                    .overlay(alignment: .bottom) { RCRule() }
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        switch tab {
                        case .phase: phase
                        case .clock: clock
                        case .openings: openings
                        case .strengths: strengths
                        }
                    }
                    .padding(RCSpacing.cardPadding)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if breakdown.clock == nil {
                Text("These games have no clock data, so there is no Clock tab.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
            }
        }
    }

    private var tabs: [Tab] { breakdown.clock == nil ? [.phase, .openings, .strengths] : [.phase, .clock, .openings, .strengths] }

    private func sentence(_ text: String) -> some View { Text(verbatim: text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text) }

    @ViewBuilder private var phase: some View {
        sentence(breakdown.phase.sentence)
        ForEach(breakdown.phase.rows, id: \.label) { row in
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                pair {
                    Text(verbatim: row.label).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text).frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: WeaknessText.phase(row)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                }
                if let you = row.you {
                    PhaseBar(value: you, color: row.band.map { you < $0 } == true ? RCColor.bad : RCColor.accent)
                    if let band = row.band { PhaseBar(value: band, color: RCColor.textMuted) }
                }
            }
            .accessibilityElement(children: .combine)
        }
        HStack(spacing: RCSpacing.s16) {
            LegendDot(color: RCColor.accent, text: "You")
            if let band { LegendDot(color: RCColor.textMuted, text: "Players rated \(band)") }
        }
    }

    @ViewBuilder private var clock: some View {
        if let clock = breakdown.clock {
            sentence(clock.sentence)
            let most = max(clock.buckets.compactMap(\.per100).max() ?? 0, 0.1)
            HStack(alignment: .bottom, spacing: RCSpacing.s12) {
                ForEach(clock.buckets, id: \.key) { bucket in
                    VStack(spacing: RCSpacing.s6) {
                        Text(verbatim: bucket.per100.map(WeaknessText.number) ?? "—").rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft)
                        VStack(spacing: 0) {
                            Spacer(minLength: 0)
                            Rectangle().fill(bucket.per100 == most ? RCColor.bad : RCColor.accent)
                                .frame(height: bucket.per100.map { 120 * max(0.02, $0 / most) } ?? 0)
                        }
                        .frame(height: 120)
                        Text(verbatim: bucket.label).rcTextStyle(RCType.axis, capped: true).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(clock.ariaLabel)
        }
    }

    @ViewBuilder private var openings: some View {
        if breakdown.openings.isEmpty {
            sentence("Not enough games per opening yet.")
        } else {
            ForEach(breakdown.openings, id: \.family) { row in
                pair {
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Text(verbatim: row.family).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                        Text(verbatim: [row.ecoRange, WeaknessText.opening(row.note)].compactMap { $0 }.joined(separator: " · "))
                            .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: "\(row.games) \(TrainText.plural(row.games, "game"))").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    Text(verbatim: "\(row.scorePct)%").rcTextStyle(RCType.rating).foregroundStyle(RCColor.text)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder private var strengths: some View {
        Text("What you already do well").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
        if breakdown.strengths.isEmpty {
            sentence("Nothing stands out yet. Strengths show once a pattern holds across 20 games.")
        } else {
            ForEach(breakdown.strengths, id: \.self) { text in
                HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                    RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.good)
                    sentence(text)
                }
            }
        }
    }
}

private struct PhaseBar: View {
    let value: Int
    let color: Color

    var body: some View {
        GeometryReader { proxy in Rectangle().fill(color).frame(width: proxy.size.width * min(1, max(0, Double(value) / 100))) }
            .frame(height: 6)
            .background(RCColor.fill, ignoresSafeAreaEdges: [])
            .accessibilityHidden(true)
    }
}

// MARK: - Drill

/// How many positions, and whether matched puzzles fill it up (07 §11.5).
struct DrillSheet: View {
    let row: WeaknessProfile.Row
    let rating: Int?
    let model: WeaknessModel
    let started: (String) -> Void
    @State private var size = 10
    @State private var mix = true
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let preview = DrillPreview(row, size: size, mix: mix, rating: rating)
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: "Drill \(row.label.prefix(1).lowercased())\(row.label.dropFirst())").rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            RCSegmented(DrillPreview.sizes, selection: $size) { textSize.isAccessibilitySize ? "\($0)" : "\($0) positions" }
            RCCheckbox("Fill with matched Lichess puzzles", note: preview.lock, state: preview.mixes ? .on : .off) { mix.toggle() }
                .disabled(preview.lock != nil)
                .accessibilityIdentifier("drill-mix")
            Text(verbatim: preview.line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).accessibilityIdentifier("drill-line")
            if let pause = model.starter.pause { PauseLine(text: pause.text, end: pause.end) }
            RCButton(preview.total == 0 ? "Start drill" : preview.button, size: .large, fills: true, isLoading: model.starter.isBusy) {
                Task { if let ref = await model.start(row, size: size, preview: preview) { started(ref) } }
            }
            .disabled(preview.total == 0 || model.starter.isBusy)
            .accessibilityIdentifier("drill-start")
        }
    }
}
