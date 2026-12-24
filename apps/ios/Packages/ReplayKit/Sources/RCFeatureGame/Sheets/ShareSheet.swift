import RCChess
import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// The link to a game and its moves as a file.
struct ShareSheet: View {
    let stage: GameStage
    @Environment(\.services) private var services
    @Environment(\.toasts) private var toasts
    @State private var file: URL?
    @State private var problem = false

    var body: some View {
        VStack(spacing: 0) {
            if stage.isOnServer {
                let link = services.config.webURL("/game/\(stage.ref)")
                ShareLink(item: link) { row("Share Link", icon: .share) }.buttonStyle(.plain)
                RCMenuRow("Copy Link", icon: .copyLink) {
                    Pasteboard.copy(link.absoluteString)
                    stage.sheet = nil
                    toasts?.show("Link copied", kind: .success)
                }
            }
            if let file {
                ShareLink(item: file) { row("Download PGN", icon: .download) }.buttonStyle(.plain)
            } else if problem {
                RCMenuRow("Couldn’t make the PGN file. Try Again", icon: .retry) { Task { await makeFile() } }
            } else {
                HStack(spacing: RCSpacing.s12) {
                    RCSpinner()
                    Text(verbatim: "Preparing the PGN file…").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, RCSpacing.sheetPadding)
                .frame(minHeight: RCSize.menuItem)
            }
        }
        .padding(.bottom, RCSpacing.s8)
        .task { await makeFile() }
    }

    private func row(_ title: String, icon: RCIcon) -> some View {
        HStack(spacing: RCSpacing.s12) {
            icon.scaled(size: RCSize.iconControlBar)
            Text(verbatim: title).rcTextStyle(RCType.button)
            Spacer(minLength: 0)
        }
        .foregroundStyle(RCColor.text)
        .padding(.horizontal, RCSpacing.sheetPadding)
        .frame(minHeight: RCSize.menuItem)
        .contentShape(.rect)
    }

    private func makeFile() async {
        problem = false
        var text: Data?
        // The server's file also has the opening. Without it the moves on the screen make the same game.
        if stage.isOnServer, services.session.isMember { text = try? await services.api.data(.gamePGN(stage.ref)).value }
        if text == nil { text = stage.pgn.map { Data($0.utf8) } }
        let place = FileManager.default.temporaryDirectory.appending(path: "ReplayChess-\(stage.ref.suffix(8)).pgn")
        guard let text, (try? text.write(to: place, options: .atomic)) != nil else {
            problem = true
            return
        }
        file = place
    }
}

enum Pasteboard {
    @MainActor
    static func copy(_ text: String) {
        #if os(iOS)
            UIPasteboard.general.string = text
        #endif
    }
}

extension GameStage {
    var pgn: String? {
        let s = state
        let event: PGN.Event =
            switch s.mode {
            case .friend: .friend
            case .online: .online
            case .tournament: .tournament
            case .bot, .unknown: .bot
            }
        return try? PGN(
            ref: ref, event: event, date: s.result?.endedAt ?? s.serverNow, white: s.players.w.displayName, black: s.players.b.displayName,
            startFEN: s.startFen, moves: s.moveList, clocks: s.clocksMs, clock: s.tc?.setting, method: s.result?.method, winner: s.result?.winner
        ).text()
    }
}
