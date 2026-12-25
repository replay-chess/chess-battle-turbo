import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// What the page of one position decides (docs/native/analysis/09 §5.4).
struct PositionView {
    let position: PositionDetail

    var hero: PositionDetail.LegendRef? {
        position.heroSide == .white ? position.legendRefs.white : position.legendRefs.black
    }

    /// A living person is never named in a call to action.
    func playLabel(_ visitor: Visitor) -> String {
        visitor.label(hero?.living == true ? "Play This Position" : "Play vs Bot", to: "Play")
    }

    /// "as Topalov · Black": the engine and the member take the places of the two players.
    func seat(_ side: Side) -> String { "as \(LearnText.shortName(side == .white ? position.white : position.black)) · \(side.name)" }

    var title: String { position.title?.trimmed ?? "\(position.white) vs \(position.black)" }

    var eyebrow: String { LearnText.event(position.event, position.year, round: position.round.map(Self.round)) }

    /// The server sends "4" or "Round 4".
    static func round(_ round: String) -> String { round.trimmed.allSatisfy(\.isNumber) && !round.trimmed.isEmpty ? "Round \(round.trimmed)" : round }

    /// The story, then what the member does.
    var blurb: String {
        [position.blurb?.trimmed, "You play \(position.heroSide.name) from here."].compactMap { $0 }.filter { !$0.isEmpty }
            .joined(separator: " ")
    }

    func isAvailable(at now: Date) -> Bool { position.availableFrom.map { $0 <= now } ?? true }
}

/// LN4: one position of a legend's game.
struct PositionScreen: View {
    let slug: String
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var page = Loader<PositionDetail>()
    @State private var size = CGSize.zero

    private var access: LearnAccess { LearnAccess(session: services.session) }
    private var isWide: Bool { size.width >= 700 && !textSize.isAccessibilitySize }

    var body: some View {
        LearnPage(refresh: { await load(reload: true) }) {
            if page.isOffline, page.value != nil { OfflineNote { await load(reload: true) } }
            content
        } bottom: {
            if let position = page.value.map(PositionView.init), access.showsPractice, position.isAvailable(at: services.clock.now) {
                LearnActions(note: "Saved to your games and reviewed by the coach.") {
                    RCButton(
                        page.isOffline ? "Connect to Start a Game" : position.playLabel(access.visitor), icon: .tabPlay, size: .large,
                        fills: true, action: play
                    )
                    .disabled(page.isOffline)
                    .accessibilityIdentifier("position-play")
                }
            }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .topBarTitle("Legend Position")
        .catalogTask(slug, access.catalogVersion) { await load() }
    }

    @ViewBuilder private var content: some View {
        if let position = page.value.map(PositionView.init) {
            if isWide {
                HStack(alignment: .top, spacing: RCSpacing.s32) {
                    stage(position).frame(width: min(RCSize.maxBoardReview, size.width * 0.52, max(RCSize.minBoard, size.height - 160)))
                    words(position).padding(.top, RCSize.playerBar)
                }
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: 1120)
                .frame(maxWidth: .infinity)
            } else {
                stage(position)
                words(position).padding(RCSpacing.screenMargin)
            }
        } else if let error = page.error {
            if error.code == .notFound {
                RCEmptyState(
                    "Position not found",
                    message: "This link may be old, or the position was removed. The other legend positions are still there.",
                    art: .entryLegend, primary: .init("Back to Positions") { navigator.replace(.legendPositions) })
            } else {
                LoadFailure(title: "Failed to fetch the position", message: "The position server didn’t answer. Your connection looks fine.")
                    .view(error) { await load(reload: true) }
            }
        } else {
            RCSkeletonGroup {
                RCSkeleton(height: isWide ? 420 : size.width).padding(.vertical, RCSize.playerBar)
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    RCSkeleton(width: 160, height: 11)
                    RCSkeleton(width: 240, height: 34)
                    RCSkeleton(width: 200, height: 22)
                    RCSkeleton(height: 40)
                }
                .padding(.horizontal, RCSpacing.screenMargin)
            }
        }
    }

    private func stage(_ view: PositionView) -> some View {
        let hero = view.position.heroSide
        return VStack(spacing: 0) {
            RCPlayerBar(
                RCPlayer("Engine", look: .neutral), note: RCPlayerNote(view.seat(hero.opposite)), clock: clock(view), boardEdge: .bottom)
            RCBoardPicture(BoardModel(fen: view.position.fen, orientation: hero), look: .live, label: view.position.label)
            RCPlayerBar(
                RCPlayer("You", look: .ink), note: RCPlayerNote(view.seat(hero)), clock: clock(view), boardEdge: .top)
        }
    }

    private func clock(_ view: PositionView) -> RCClockFace {
        .idle(Milliseconds(view.position.tc.initialSeconds) * 1000)
    }

    private func words(_ view: PositionView) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                if !view.eyebrow.isEmpty { LearnOverline(view.eyebrow) }
                Text(verbatim: view.title.curly).rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
            }
            RCFlow {
                RCTag(LearnText.toMove(view.position.sideToMove), size: .medium)
                RCTag(LearnText.clockTag(view.position.tc), size: .medium)
                RCTag("vs engine", size: .medium)
            }
            Text(verbatim: view.blurb.curly).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            if let opening = view.position.openingName?.trimmed, !opening.isEmpty {
                Text(verbatim: LearnText.line([view.position.ecoCode, opening])).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
            if let hero = view.hero {
                RCButton("About This Game", trailingIcon: .forward, kind: .secondary, fills: textSize.isAccessibilitySize) {
                    navigator.push(.legend(slug: hero.slug))
                }
                .accessibilityHint("Opens the page of \(hero.name)")
            }
        }
        .frame(maxWidth: 560, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func play() {
        services.analytics.capture("legend_cta_clicked", ["position": .string(slug), "target": .string("play")])
        navigator.openForMember(.legendStart(slug: slug, entry: .detail), services, surface: "position")
    }

    private func load(reload: Bool = false) async {
        await page.load(.position(slug, version: access.catalogVersion), from: services.api, reload: reload)
    }
}
