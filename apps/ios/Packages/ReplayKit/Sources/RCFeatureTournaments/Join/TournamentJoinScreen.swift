import RCBoard
import RCData
import RCDesign
import SwiftUI

struct TournamentJoinScreen: View {
    let entry: TournamentJoinModel.Entry
    let inviter: String?

    var body: some View {
        ScreenModel {
            TournamentJoinModel(entry, inviter: inviter, services: $0, navigator: $1)
        } content: {
            TournamentJoinView(model: $0)
        }
    }
}

struct TournamentJoinView: View {
    let model: TournamentJoinModel
    @Environment(\.services) private var services
    @Environment(\.screenActive) private var isActive
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
            .topBarTitle("Join the Tournament")
            // Again after the sign-in and after the purchase, which finish the join that began here.
            .task(id: Visit(isActive: isActive && scenePhase == .active, isSignedIn: services.session.me != nil, isMember: services.session.isMember)) {
                if isActive, scenePhase == .active { await model.load() }
            }
            .task(id: isActive) {
                while isActive, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(1))
                    model.tick()
                }
            }
            .onDisappear { model.disappear() }
    }

    private struct Visit: Hashable { var isActive, isSignedIn, isMember: Bool }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: JoinSkeleton()
        case .failed(let error): LoadFailed(error: error, what: "The Invite") { await model.load() }
        case .missing: ArenaMissing(isInvite: model.entry.isInvite)
        case .ready: if let card = model.card { JoinCard(model: model, card: card) }
        }
    }
}

extension TournamentJoinModel.Entry {
    var isInvite: Bool {
        switch self {
        case .invite: true
        case .arena(_, let code): code != nil
        }
    }
}

private struct JoinCard: View {
    let model: TournamentJoinModel
    let card: TournamentCard
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        GeometryReader { place in
            let isWide = place.size.width >= 700 && place.size.width > place.size.height
            ScrollView {
                Group {
                    if isWide {
                        HStack(alignment: .top, spacing: RCSpacing.s24) {
                            picture(side: min(place.size.height * 0.7, 360)).frame(maxWidth: .infinity)
                            words.frame(maxWidth: .infinity)
                        }
                    } else {
                        VStack(alignment: .leading, spacing: RCSpacing.s16) {
                            picture(side: max(min(place.size.height * 0.34, 280), 160)).frame(maxWidth: .infinity)
                            words
                        }
                    }
                }
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: isWide ? 960 : Self.columnMax)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(RCColor.bg)
        .safeAreaInset(edge: .bottom, spacing: 0) { footer }
    }

    private func picture(side: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            RCBoardPicture(BoardModel(fen: card.source.fen), look: .lesson, label: ArenaCopy.boardLabel(card.source))
                .frame(width: side, height: side)
            Overline(ArenaCopy.caption(card.source)).frame(maxWidth: textSize.isAccessibilitySize ? .infinity : side, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s6) {
                if let inviter = model.inviter { Overline("You’re invited by \(inviter.displayName)") }
                Text(verbatim: card.name).rcTextStyle(RCType.result).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: card.description).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
            .fixedSize(horizontal: false, vertical: true)
            facts
            AdaptiveRow {
                FaceRow(people: card.topAvatars)
                Text(verbatim: ArenaCopy.places(card.players, cap: isOver ? nil : card.cap)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let notice = model.notice {
                RCBanner(notice.text, kind: notice.kind == .good ? .good : notice.kind == .warn ? .warn : .info)
                    .accessibilityIdentifier("join-notice")
            }
            if !isOver { rules }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var isOver: Bool { [.finished, .cancelled].contains(model.state) }

    private var rules: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
                ForEach(ArenaCopy.rules, id: \.self) { rule in
                    HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                        Text("·").accessibilityHidden(true)
                        Text(verbatim: rule).fixedSize(horizontal: false, vertical: true)
                    }
                    .rcTextStyle(RCType.ui)
                    .foregroundStyle(RCColor.textSoft)
                }
        }
    }

    private var facts: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(alignment: .top, spacing: RCSpacing.s8))
        return layout {
            fact(startName, startValue, isMono: true)
            fact("Length", "\(card.durationMinutes) min")
            fact("Clock", card.clock.label)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var isRunning: Bool { model.untilStart <= 0 && card.endsAt != nil && !isOver }
    private var startName: String { model.state == .finished ? "Finished" : isRunning ? "Ends" : "Starts in" }
    private var startValue: String {
        switch model.state {
        case _ where isRunning: ArenaCopy.time(card.endsAt ?? card.startsAt)
        case .finished: ArenaCopy.day(card.finishedAt ?? card.endsAt ?? card.startsAt)
        case .cancelled: "–"
        default: ArenaCopy.startsIn(model.untilStart)
        }
    }

    private func fact(_ name: String, _ value: String, isMono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            Overline(name)
            Text(verbatim: value).rcTextStyle(isMono ? RCType.move : RCType.button).foregroundStyle(RCColor.text)
                .monospacedDigit()
            Spacer(minLength: 0)
        }
        .padding(RCSpacing.s12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
    }

    private var footer: some View {
        ActionBar {
            if let problem = model.joining.problem {
                RCBanner(problem, kind: .bad).accessibilityIdentifier("join-problem")
            }
            RCButton(
                model.action.title, trailingIcon: isJoin ? nil : .forward, size: .large, fills: true, isLoading: model.joining.isJoining,
                loadingTitle: "Joining…"
            ) { model.run() }
            .accessibilityIdentifier("join-button")
            if let note = model.gateNote {
                Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if model.action != .findAnother {
                RCButton("All Tournaments", kind: .text) { model.openList() }
            }
        }
    }

    private var isJoin: Bool { if case .join = model.action { true } else { false } }
    private static let columnMax: CGFloat = 560
}

private struct JoinSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                RCSkeleton(width: 240, height: 240).frame(maxWidth: .infinity)
                RCSkeleton(width: 140, height: RCSpacing.s12)
                RCSkeleton(width: 240, height: RCSpacing.s32)
                HStack(spacing: RCSpacing.s8) { ForEach(0..<3, id: \.self) { _ in RCSkeleton(height: 64) } }
                RCSkeleton(height: RCSpacing.s12)
                RCSkeleton(width: 220, height: RCSpacing.s12)
                Spacer(minLength: 0)
            }
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
    }
}
