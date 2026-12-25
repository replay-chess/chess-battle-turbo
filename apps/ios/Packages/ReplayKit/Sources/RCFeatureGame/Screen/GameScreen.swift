import RCBoard
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// `/game/{ref}`: finds the game, then shows it.
struct GameScreen: View {
    let ref: String
    @State private var loader: GameLoader?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch loader?.phase ?? .loading {
            case .loading: GameLoadingView(back: { navigator.pop() })
            case .open(let stage): GameStageView(stage: stage).id(ObjectIdentifier(stage))
            case .missing:
                GameProblem(back: { navigator.pop() }) {
                    RCEmptyState(
                        "Game not found", message: "This game doesn’t exist or is no longer available.", icon: .info, art: .error404,
                        primary: .init("Back to Play") { leave() })
                }
            case .gone:
                GameProblem(back: { navigator.pop() }) {
                    RCEmptyState(
                        "This game is over", message: "It was only on this phone, and finished games are not kept there.", icon: .info, art: .emptyGames,
                        primary: .init("New Game") { navigator.replace(.play(PlayHubLink(tab: .bot))) })
                }
            case .needsMembership(let reason):
                GameProblem(back: { navigator.pop() }) {
                    RCEmptyState(
                        "Members can open this game", message: "Online games, watching and saved games are part of the membership.", icon: .info, art: .membership,
                        primary: .init("See Membership") { navigator.showPaywall(reason) }, link: .init("Back to Play") { leave() })
                }
            case .failed(let error):
                GameProblem(back: { navigator.pop() }) {
                    if error.isConnectivity {
                        RCErrorState(
                            "You’re offline", message: "This game is on our server. It opens as soon as you’re back online.", art: .offline,
                            retry: { await loader?.load() })
                    } else {
                        RCErrorState("Couldn’t load this game", message: "Something went wrong on our side.", retry: { await loader?.load() })
                    }
                }
            }
        }
        .task {
            if loader == nil { loader = GameLoader(ref: ref, services: services) }
            await loader?.load()
        }
        .onChange(of: services.realtime.status) { _, status in
            guard status == .live else { return }
            if let stage = loader?.stage { stage.networkReturned() } else { Task { await loader?.load() } }
        }
        .onChange(of: scenePhase) { _, phase in
            // A look at the app switcher or Control Centre does not stop a game: the app is still in sight.
            if phase != .inactive { loader?.stage?.setActive(phase == .active) }
        }
    }

    private func leave() { navigator.replace(.play()) }
}

/// The place of the game while it loads: nothing jumps when the pieces come.
private struct GameLoadingView: View {
    let back: @MainActor () -> Void

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back", action: back), title: nil) { EmptyView() }
            GeometryReader { stage in
                let layout = StageLayout(stage.size)
                VStack(spacing: 0) {
                    RCPlayerBarSkeleton(isCompact: layout.isCompact)
                    RCSkeleton(width: nil, height: layout.boardSide(zone: 0)).frame(width: layout.boardSide(zone: 0))
                    RCPlayerBarSkeleton(isCompact: layout.isCompact)
                    RCSpinner().padding(.top, RCSpacing.s24)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(GameCopy.Zone.loading)
    }
}

private struct GameProblem<Content: View>: View {
    let back: @MainActor () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back", action: back), title: nil) { EmptyView() }
            ScrollView { content.frame(maxWidth: .infinity).padding(.vertical, RCSpacing.s40) }
        }
    }
}

/// How the stage divides its place.
struct StageLayout: Equatable {
    let size: CGSize
    /// The board on the left, everything else on the right.
    let isSide: Bool
    let isCompact: Bool

    static let minPanel: CGFloat = 320
    /// What the card of a finished game needs to show its result, its accuracy and its buttons without scrolling.
    static let card: CGFloat = 316

    init(_ size: CGSize) {
        self.size = size
        isSide = size.width > size.height
        isCompact = size.height <= RCSize.compactStageHeight
    }

    var bar: CGFloat { isCompact ? RCSize.playerBarCompact : RCSize.playerBar }

    /// The widest board. `zone`: what has to stay visible under it.
    func boardSide(zone: CGFloat) -> CGFloat {
        let height = size.height - 2 * bar - (isSide ? 0 : zone)
        let width = isSide ? size.width - Self.minPanel : size.width
        return max(min(RCSize.minBoard, width), min(height, width, RCSize.maxBoardPlay))
    }
}
