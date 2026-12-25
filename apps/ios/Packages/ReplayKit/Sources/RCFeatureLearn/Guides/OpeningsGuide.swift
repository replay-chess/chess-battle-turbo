import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The guide about openings. The text of parts 1, 3 and 4 is the website's, word for word
/// (`apps/web/app/(marketing)/(learn)/learn/openings/page.tsx`).
enum OpeningsGuide {
    /// The line of the drill in part 2.
    static let drill = "italian-game"

    enum Block: Hashable {
        case heading(String)
        case text(String)
    }

    struct Part: Identifiable, Hashable {
        let id: Int
        let title: String
        let blocks: [Block]
    }

    static let parts = [
        Part(
            id: 1, title: "Why openings matter less than you think",
            blocks: [
                .text(
                    "An opening is successful when it gives you a playable middlegame you understand. Memorization helps only after you can explain what each move develops, protects, attacks, or prepares."
                ),
                .heading("Connect moves to pawn structures"),
                .text(
                    "Opening names are labels; pawn structures are plans. An isolated queen’s pawn can provide activity and open files but may become a target after pieces are exchanged. A Carlsbad structure suggests minority attacks on one wing and central or kingside play on the other. A locked center gives both players time to prepare pawn breaks, so the direction of each chain matters."
                ),
                .text(
                    "When studying a line, record the usual pawn breaks, the best and worst pieces, and which exchange helps each side. Those notes remain useful across many move orders. The Morphy–Anderssen King’s Gambit shows how a kingside pawn chain can become either an attacking asset or a tactical target."
                ),
            ]),
        Part(id: 2, title: "Drill: the Italian Game", blocks: []),
        Part(
            id: 3, title: "Three principles: centre, development, king safety",
            blocks: [
                .heading("Start with the position’s needs"),
                .text(
                    "The opening is a race to make your pieces useful without creating weaknesses that follow you into the middlegame. Central influence gives pieces routes, development increases the number of pieces participating in the game, and king safety lets you open the position without losing to a forcing attack."
                ),
                .text(
                    "These ideas are more durable than any single move order. When an opponent varies early, ask which principle changed. Did they neglect the center, move the same piece twice, delay castling, or offer a pawn to gain time? That question gives you a practical response even when you have left your preparation."
                ),
            ]),
        Part(
            id: 4, title: "When to leave theory",
            blocks: [
                .heading("Build a compact opening file"),
                .text(
                    "Choose one dependable setup against each major first move. Keep the file small enough to review: a main line, the opponent’s most common alternatives, one model game, and a short list of tactical warnings. Add moves only when a real game shows that you need them."
                ),
                .text(
                    "After every game, find the first moment you no longer knew the plan. Do not automatically blame the first move that differed from a database. The useful correction may be a development decision, a missed pawn break, or an exchange that changed the structure."
                ),
                .text(
                    "For a practical baseline, read the five opening principles and the moments when they can be broken. Then test the ideas from a playable position instead of reciting moves from the starting board."
                ),
            ]),
    ]
}

/// LN10: the guide about openings, with the Italian to drill.
struct OpeningsGuideSection: View {
    private let openOpenings: (@MainActor () -> Void)?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.rcReduceMotion) private var reduceMotion
    @Environment(\.tabReselectCount) private var reselected
    @State private var opening = Loader<OpeningPage>()

    /// `openOpenings`: to the catalogue, another tab on the root of Learn.
    init(openOpenings: (@MainActor () -> Void)? = nil) { self.openOpenings = openOpenings }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                if opening.isOffline { OfflineNote { await load(reload: true) } }
                VStack(alignment: .leading, spacing: RCSpacing.s32) {
                    VStack(alignment: .leading, spacing: RCSpacing.s20) {
                        LearnHeader("Learn plans, not move lists", overline: "Guide · Openings")
                        contents(reader)
                    }
                    .id(0)
                    ForEach(OpeningsGuide.parts) { part($0) }
                    VStack(alignment: .leading, spacing: RCSpacing.s16) {
                        RCButton("Browse the Openings Catalogue", size: .large) {
                            capture("catalogue")
                            if let openOpenings { openOpenings() } else { navigator.push(.openings) }
                        }
                        Text(verbatim: "Written by Rohit Pandit").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    }
                }
                .frame(maxWidth: 640, alignment: .leading)
                .padding(RCSpacing.screenMargin)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: reselected) { scroll(to: 0, in: reader) }
        }
        .catalogTask(services.session.me?.catalogVersion) { await load() }
        .onAppear { services.analytics.capture("guide_viewed", ["guide": "openings"]) }
    }

    private func load(reload: Bool = false) async {
        await opening.load(
            .opening(OpeningsGuide.drill, version: services.session.me?.catalogVersion), from: services.api, reload: reload)
    }

    private func scroll(to part: Int, in reader: ScrollViewProxy) {
        withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { reader.scrollTo(part, anchor: .top) }
    }

    private func contents(_ reader: ScrollViewProxy) -> some View {
        RCCard("In this guide", padding: .none) {
            RCStack {
                ForEach(OpeningsGuide.parts) { part in
                    Button { scroll(to: part.id, in: reader) } label: {
                        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                            Text(verbatim: "\(part.id)").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                            Text(verbatim: part.title).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                                .multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, RCSpacing.cardPadding)
                        .padding(.vertical, RCSpacing.s12)
                        .frame(minHeight: RCSize.touchTarget)
                    }
                    .buttonStyle(LearnRowStyle())
                }
            }
        }
    }

    private func part(_ part: OpeningsGuide.Part) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCRule()
            LearnOverline("Part \(part.id)").padding(.top, RCSpacing.s4)
            Text(verbatim: part.title).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if part.id == 2 { drill }
            ForEach(part.blocks, id: \.self) { block in
                switch block {
                case .heading(let text): LearnOverline(text).padding(.top, RCSpacing.s4).accessibilityAddTraits(.isHeader)
                case .text(let text): Text(verbatim: text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
                }
            }
        }
        .id(part.id)
    }

    @ViewBuilder private var drill: some View {
        Text(verbatim: "Play White’s moves from memory. Black replies by itself. A wrong move slides back.")
            .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
        if let opening = opening.value {
            RCBoardPicture(
                BoardModel(fen: opening.fen, orientation: opening.userColor), label: "\(opening.name), after \(opening.line)"
            )
            .frame(maxWidth: 420)
            Text(verbatim: opening.line).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
        } else if opening.isLoading {
            RCSkeleton(height: 320).frame(maxWidth: 420)
        }
        LearnButtons {
            RCButton("Drill the Italian", size: .large) {
                capture("drill")
                navigator.push(.openingDrill(slug: OpeningsGuide.drill))
            }
            .accessibilityIdentifier("guide-drill")
            RCButton("Study the Ideas", kind: .secondary, size: .large) { navigator.push(.opening(slug: OpeningsGuide.drill)) }
        }
    }

    private func capture(_ target: String) {
        services.analytics.capture("guide_cta_clicked", ["guide": "openings", "target": .string(target)])
    }
}
