import RCData
import RCDesign
import SwiftUI

/// Today's plan and every way to train (07 §4).
struct HubScreen: View {
    @State private var model: HubModel
    @State private var width: CGFloat = 0
    @State private var showsStreak = false
    @State private var opensMilestones = false
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabReselectCount) private var reselects

    init(_ services: AppServices) { _model = State(initialValue: HubModel(services)) }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { reader in
                ScrollView {
                    content
                        .padding(.horizontal, RCSpacing.screenMargin)
                        .padding(.top, RCSpacing.s8)
                        .padding(.bottom, RCSpacing.s16)
                        .frame(maxWidth: isWide ? 1080 : 620)
                        .frame(maxWidth: .infinity)
                        .id("top")
                }
                .refreshable { await model.refresh() }
                .onChange(of: reselects) { withAnimation { reader.scrollTo("top", anchor: .top) } }
            }
            if let today = model.today.value, !model.isNewDay { bigButton(today) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .follows(model.today)
        .task { await model.listen() }
        .task(id: isActive && phase == .active) { if isActive, phase == .active { await model.watchTheClock() } }
        .rcSheet(isPresented: $showsStreak, title: "Your Streak", onClosed: { if opensMilestones { navigator.push(.profile(tab: .milestones)) } }) {
            if let today = model.today.value {
                StreakSheet(streak: today.streak) {
                    opensMilestones = true
                    showsStreak = false
                }
            }
        }
        .onChange(of: model.today.value?.dayKey) { _, key in if key != nil { sawHub() } }
    }

    private var isWide: Bool { width >= 700 }

    @ViewBuilder private var content: some View {
        if let reason = model.today.error?.paywallReason {
            GateContent(place: .hub, reason: reason)
        } else if let today = model.today.value, !model.isNewDay {
            if isWide {
                HStack(alignment: .top, spacing: RCSpacing.s24) {
                    VStack(alignment: .leading, spacing: RCSpacing.s16) {
                        plan(today)
                        if !today.mastery.isEmpty { MasteryCard(rows: today.mastery) }
                    }
                    .frame(maxWidth: .infinity)
                    VStack(alignment: .leading, spacing: RCSpacing.s16) {
                        streakCard(today)
                        allTraining(today)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                VStack(alignment: .leading, spacing: RCSpacing.s16) {
                    streakRow(today)
                    plan(today)
                    allTraining(today)
                }
            }
        } else if let failure = LoadFailure(model.today, "your plan") {
            RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) {
                await model.today.load(fresh: true)
            }
        } else {
            HubSkeleton()
        }
    }

    // MARK: Streak

    private func streakRow(_ today: TrainToday) -> some View {
        Button {
            opensMilestones = false
            showsStreak = true
        } label: {
            HStack(spacing: RCSpacing.s8) {
                RCIcon.streak.view(size: RCSize.iconControlBar).foregroundStyle(today.streak.current > 0 ? RCColor.accent : RCColor.textMuted)
                Text(verbatim: HubText.streak(today)).rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                Spacer(minLength: RCSpacing.s8)
                RCOfflineChip(isOffline: model.today.isOffline)
                Text(verbatim: HubText.minutes(today)).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    .multilineTextAlignment(.trailing)
            }
            .frame(minHeight: RCSize.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(HubText.streak(today)). \(HubText.minutes(today))")
        .accessibilityHint("Shows your streak and milestones")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("hub-streak")
    }

    private func streakCard(_ today: TrainToday) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            streakRow(today)
            WeekDots(days: today.streak.week, label: today.streak.aria)
        }
    }

    // MARK: Plan

    private func plan(_ today: TrainToday) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCFlow(spacing: RCSpacing.s12) {
                Text(verbatim: HubText.planTitle(today.plan)).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("hub-plan")
                if today.plan.total > 0 {
                    Text(verbatim: "\(today.plan.done) of \(today.plan.total) done").rcTextStyle(RCType.rating)
                        .foregroundStyle(HubText.isDone(today.plan) ? RCColor.good : RCColor.textSoft)
                        .padding(.top, RCSpacing.s8)
                }
            }
            if !today.plan.steps.isEmpty {
                RCCard(padding: .none) {
                    RCStack {
                        ForEach(Array(today.plan.steps.enumerated()), id: \.offset) { index, step in
                            StepRow(step: step, index: index, count: today.plan.steps.count) { open(step.href, "step_\(step.kind.rawValue)") }
                        }
                    }
                }
            }
            if let line = HubText.waiting(today) {
                Text(verbatim: line).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            if let pause = model.starter.pause { PauseLine(text: pause.text, end: pause.end) }
        }
    }

    @ViewBuilder private func bigButton(_ today: TrainToday) -> some View {
        let cta = today.plan.cta
        switch cta.kind {
        case .start, .continue:
            if !today.plan.steps.isEmpty {
                BottomBar {
                    RCButton(
                        model.today.isOffline ? "Needs a Connection" : cta.label, icon: model.today.isOffline ? .offline : nil, size: .large,
                        fills: true, isLoading: model.starter.running == .daily()
                    ) { start(.plan) }
                    .disabled(model.today.isOffline || model.starter.isBusy)
                    .accessibilityIdentifier("hub-start")
                }
            }
        case .keepGoing:
            if let href = cta.href ?? today.keepGoing?.href {
                BottomBar {
                    RCButton(cta.label, kind: .secondary, size: .large, fills: true) { open(href, "keep_going") }
                        .accessibilityIdentifier("hub-start")
                }
            }
        case .unknown: EmptyView()
        }
    }

    // MARK: All training

    private func allTraining(_ today: TrainToday) -> some View {
        RCCard("All training", padding: .none) {
            RCStack {
                RCRow("Mistake Bank", subtitle: HubText.bank(today.allTraining.bank), icon: .mistakeBank) {
                    clicked("bank")
                    navigator.push(.mistakeBank())
                }
                RCRow("Puzzles by Theme", subtitle: HubText.puzzles(today.allTraining.puzzles), icon: .themes) {
                    clicked("puzzles")
                    navigator.push(.trainSession(.puzzles(picker: true, source: .hub)))
                }
                RCRow("Weakness Profile", subtitle: today.allTraining.weakness.map(HubText.weakness) ?? "What costs you points", icon: .weaknessDrill) {
                    clicked("weakness")
                    navigator.push(.weaknessProfile)
                }
                if let lessons = today.lessons, !lessons.isEmpty {
                    RCRow("Legend Lessons", subtitle: HubText.lessons(lessons), icon: .tabLearn) {
                        clicked("lessons")
                        let next = lessons.lazy.compactMap(\.nextSlug).first
                        navigator.push(next.map { .lesson(slug: $0, from: .train) } ?? .legends)
                    }
                }
                if let lines = today.openingLines, lines.total > 0 {
                    RCRow(
                        "Opening Lines", subtitle: model.starter.running == .openings(source: .hub) ? "Starting…" : HubText.openings(lines), icon: .openingLines
                    ) {
                        clicked("openings")
                        if lines.due > 0 { start(.openings) } else { navigator.push(.openingsGuide) }
                    }
                }
            }
        }
    }

    // MARK: Actions

    private func start(_ what: HubModel.Start) {
        Task {
            guard let session = await model.start(what, say: { toasts?.show($0, kind: .error) }) else { return }
            navigator.push(.trainSession(.resume(session.ref)))
        }
    }

    private func open(_ href: String, _ target: String) {
        clicked(target)
        navigator.open(path: href)
    }

    private func clicked(_ target: String) { services.analytics.capture("train_hub_link_clicked", ["target": .string(target)]) }

    private func sawHub() {
        guard let today = model.today.value else { return }
        services.analytics.capture(
            "train_hub_viewed",
            [
                "state": .string(today.state.rawValue), "due_shown": .int(Int64(today.due.shown)), "due_raw": .int(Int64(today.due.raw)),
                "plan_done": .int(Int64(today.plan.done)), "plan_total": .int(Int64(today.plan.total)), "streak": .int(Int64(today.streak.current)),
            ])
    }
}

private struct StepRow: View {
    let step: TrainToday.Step
    let index: Int
    let count: Int
    let action: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let tag = HubText.tag(step, at: index)
        RCRow(step.title, subtitle: step.subtitle, action: action) {
            HStack(spacing: RCSpacing.s12) {
                Text(verbatim: "\(index + 1)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textMuted)
                HubText.icon(step.kind).scaled(size: RCSize.iconTab).foregroundStyle(step.status == .done ? RCColor.textMuted : RCColor.text)
            }
        } trailing: {
            HStack(spacing: RCSpacing.s8) {
                if !textSize.isAccessibilitySize { RCTag(tag.text, tone: tag.tone, icon: step.status == .done ? .statusGood : nil) }
                RCRowArrow()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(HubText.spoken(step, at: index, of: count))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("hub-step-\(index + 1)")
    }
}

/// Bars of the four themes the member trains most: wide screens only.
private struct MasteryCard: View {
    let rows: [TrainToday.Mastery]

    var body: some View {
        RCCard("Theme mastery", padding: .regular) {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                ForEach(rows, id: \.key) { row in
                    HStack(spacing: RCSpacing.s12) {
                        Text(verbatim: row.label).rcTextStyle(RCType.ui).foregroundStyle(RCColor.text).frame(width: 120, alignment: .leading)
                        RCProgressBar(Double(row.pct) / 100, label: row.label)
                        Text(verbatim: "\(row.pct)%").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(row.label) \(row.pct) percent")
                }
            }
        }
    }
}

private struct HubSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                RCSkeleton(width: 180, height: 18)
                RCSkeleton(width: 150, height: 28)
                RCCard(padding: .none) { VStack(spacing: 0) { ForEach(0..<3, id: \.self) { _ in RCSkeletonRow() } } }
                RCSkeleton(height: RCSize.buttonLarge)
            }
        }
    }
}
