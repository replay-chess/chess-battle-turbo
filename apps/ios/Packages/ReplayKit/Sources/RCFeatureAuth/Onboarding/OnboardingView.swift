import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The set-up after the first sign-in: accounts, level, goals and the plan (ON1 to ON8).
struct OnboardingScreen: View {
    @Environment(\.services) private var services

    var body: some View { OnboardingView(OnboardingModel(services, at: startStep, lichess: AuthFeature.lichess())) }

    /// The person's own step comes from the session. `-RCRoute app:onboarding/goals` asks for another one.
    private var startStep: OnboardingStep? {
        #if DEBUG
        let route = LaunchOptions(arguments: ProcessInfo.processInfo.arguments).route.flatMap(AppRoute.init(debugName:))
        if case .onboarding(let asked) = route { return asked }
        #endif
        return nil
    }
}

struct OnboardingView: View {
    @State private var model: OnboardingModel
    @Environment(\.toasts) private var toasts

    init(_ model: @autoclosure @escaping () -> OnboardingModel) { _model = State(initialValue: model()) }

    var body: some View {
        VStack(spacing: 0) {
            OnboardingHeader(model: model)
            ZStack {
                switch model.shown {
                case .welcome, .unknown: WelcomeStep(model: model)
                case .link: LinkStep(model: model)
                case .confirm: ConfirmStep(model: model)
                case .level: LevelStep(model: model)
                case .goals: GoalsStep(model: model)
                case .plan: PlanStep(model: model)
                case .activating: ActivatingStep(model: model)
                case .done: DoneStep(model: model)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .transition(.opacity)
            .id(model.shown)
        }
        .rcAnimation(RCMotion.fade, value: model.shown)
        .background { RCColor.bg.ignoresSafeArea() }
        #if os(iOS)
        .simultaneousGesture(edgeSwipe)
        #endif
        .task(id: model.step) { await model.entered() }
        .task(id: model.shown) {
            if model.shown == .activating || model.shown == .done { await model.watchImport() }
        }
        .onChange(of: model.shown) { AccessibilityNotification.ScreenChanged().post() }
        .onChange(of: model.isMember) { model.membershipChanged() }
        .onChange(of: model.notice) { _, notice in
            guard let notice else { return }
            toasts?.show(notice)
            model.notice = nil
        }
    }

    #if os(iOS)
    /// The system's way back. The steps are one screen, so the navigation stack has nothing to go back to.
    private var edgeSwipe: some Gesture {
        DragGesture(minimumDistance: 24, coordinateSpace: .global).onEnded { drag in
            if drag.startLocation.x < 24, drag.translation.width > 80, abs(drag.translation.height) < 80 { model.back() }
        }
    }
    #endif
}

// MARK: - Welcome (ON1)

private struct WelcomeStep: View {
    let model: OnboardingModel

    var body: some View {
        OnboardingPage(board: .legend("Your first legend position"), art: .onbWelcome) {
            StepTitle(
                "Welcome, \(model.name).",
                "ReplayChess is your chess coach. It analyses your Chess.com and Lichess games, finds the mistakes you keep making, and turns them into a short daily plan of reviews and puzzles.")
            VStack(spacing: 0) {
                RCRule()
                row("01", "Link Chess.com or Lichess", "30 s")
                row("02", "Tell us your level", "10 s")
                row("03", "Pick your goals", "10 s")
                row("04", plan.title, plan.note)
            }
            Text("About a minute. You can change all of it later in Settings.")
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        } footer: {
            RCButton("Get Started", trailingIcon: .forward, size: .large, fills: true, isLoading: model.work == .saving) {
                Task { await model.start() }
            }
            .accessibilityIdentifier("onboarding-next")
        }
    }

    /// A trial is named only when the store gives this person one (R29), and nothing here has to be bought.
    private var plan: (title: String, note: String) {
        if model.isMember {
            guard let trial = model.me?.entitlement.trial, trial.active else { return ("Your membership is active", "") }
            return ("Your free trial has started", trial.daysLeft.map { "\($0) \($0 == 1 ? "day" : "days") left" } ?? "Trial")
        }
        if let days = model.trialDays { return ("Start your free trial", "\(days) days free") }
        return ("See what a membership adds", "Optional")
    }

    private func row(_ number: String, _ title: String, _ note: String) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                Text(verbatim: number).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                Text(verbatim: title).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: note).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.trailing)
            }
            .padding(.vertical, RCSpacing.sheetGap)
            .accessibilityElement(children: .combine)
            RCRule()
        }
    }
}

// MARK: - Level (ON4)

private struct LevelStep: View {
    let model: OnboardingModel
    @Environment(\.rcHaptic) private var haptic

    var body: some View {
        OnboardingPage(board: board, art: .onbLevel) {
            StepTitle(
                "Where are you now?",
                model.suggestion == nil
                    ? "No linked account, so pick the level that fits. A rough guess is fine; the coach adjusts after a few games." : nil)
            if let found = model.suggestion {
                StepBox(
                    icon: .settingsConnections,
                    text: Text("From \(found.provider.siteName): ")
                        + Text(verbatim: "\(found.pool.title) \(found.shownRating)").font(RCType.move.font)
                        + Text(". We picked the level for you; change it if it feels off."))
            }
            VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                StepLabel("Your level")
                RCFlow(spacing: RCSpacing.s8) {
                    ForEach(RatingBand.offered, id: \.self) { band in
                        RCChip(band.title, isOn: model.band == band) {
                            guard model.band != band else { return }
                            model.band = band
                            haptic(.valueStep)
                        }
                        .accessibilityIdentifier("level-\(band.rawValue)")
                    }
                }
                Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } footer: {
            RCButton("Continue", trailingIcon: .forward, size: .large, fills: true, isLoading: model.work == .saving) {
                Task { await model.saveLevel() }
            }
            .disabled(model.band == nil || model.work == .skipping)
            .accessibilityIdentifier("onboarding-next")
            SkipButton(title: "Skip", model: model) { await model.skipLevel() }
        }
    }

    private var note: String {
        guard let rating = model.startRating else { return "Pick one to continue." }
        if model.band == .newToChess { return "We’ll start with how the pieces work together, not ratings." }
        return "Puzzles start near \(rating / 50 * 50), and coach lines skip what you already know."
    }

    private var board: StepBoard? {
        guard let fen = (model.band ?? .r800to1200).samplePuzzle else { return nil }
        let isBlack = fen.contains(" b ")
        return StepBoard(
            model: BoardModel(fen: fen, orientation: isBlack ? .black : .white), title: "A puzzle at your level",
            label: "A puzzle at your level. \(isBlack ? "Black" : "White") to move.")
    }
}

/// The quiet way past a step.
struct SkipButton: View {
    let title: String
    let model: OnboardingModel
    let run: @MainActor () async -> Void

    var body: some View {
        RCButton(title, kind: .text, isLoading: model.work == .skipping) { Task { await run() } }
            .disabled(model.isBusy && model.work != .skipping)
            .accessibilityIdentifier("onboarding-skip")
    }
}

// MARK: - Goals (ON5)

private struct GoalsStep: View {
    @Bindable var model: OnboardingModel
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        OnboardingPage {
            StepTitle("What do you want from it?", "Pick any. Your Home screen leads with these.")
            VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                StepLabel("Goals")
                RCFlow(spacing: RCSpacing.s8) {
                    ForEach(OnboardingGoal.offered, id: \.self) { goal in
                        let isOn = model.goals.contains(goal)
                        RCChip(goal.title, icon: isOn ? .selected : nil, isOn: isOn) {
                            model.toggle(goal)
                            haptic(.valueStep)
                        }
                        .accessibilityIdentifier("goal-\(goal.rawValue)")
                    }
                }
            }
            VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                StepLabel("Time a day")
                RCSegmented([5, 10, 20], selection: $model.minutes, hugs: true) { "\($0) min" }
            }
            day
        } footer: {
            RCButton("Continue", trailingIcon: .forward, size: .large, fills: true, isLoading: model.work == .saving) {
                Task { await model.saveGoals() }
            }
            .disabled(model.goals.isEmpty || model.work == .skipping)
            .accessibilityHint(model.goals.isEmpty ? "Pick at least one goal to continue." : "")
            .accessibilityIdentifier("onboarding-next")
            SkipButton(title: "Skip", model: model) { await model.skipGoals() }
        }
    }

    private var day: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                HStack(alignment: .firstTextBaseline) {
                    StepLabel("Your day")
                    Spacer(minLength: RCSpacing.s12)
                    if !model.goals.isEmpty {
                        Text(verbatim: "\(model.day.total) min a day").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                    }
                }
                if model.goals.isEmpty {
                    Text("Choose a goal to see a sample day.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                }
                ForEach(model.day.rows) { row in
                    VStack(spacing: RCSpacing.s12) {
                        if row.id != model.day.rows.first?.id { RCRule(RCColor.borderSubtle) }
                        HStack(spacing: RCSpacing.s12) {
                            if let art = row.goal.art, art.isAvailable, !textSize.isAccessibilitySize {
                                art.image.resizable().scaledToFit().frame(width: art.size, height: art.size)
                            }
                            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                                Text(verbatim: row.title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                                Text(verbatim: row.note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            Text(verbatim: row.minutes.map { "\($0) min" } ?? "Any time")
                                .rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .rcAnimation(RCMotion.fade, value: model.goals)
    }
}

extension OnboardingGoal {
    /// The object that stands for the goal in the sample day.
    fileprivate var art: RCArt? {
        switch self {
        case .stopBlundering: .onbGoalBlunders
        case .learnOpenings: .onbGoalOpenings
        case .improveEndgames: .onbGoalEndgames
        case .studyLegends: .onbGoalLegends
        case .playFriends: .onbGoalFriends
        default: nil
        }
    }
}
