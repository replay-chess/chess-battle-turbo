import Foundation
import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// "Share this position": a link to one position of the game. Nothing is public before the button is pressed.
struct SharePositionSheet: View {
    let ref: String
    /// The position after this ply; -1 is the start.
    let ply: Int
    let fen: String
    let orientation: Side
    let subtitle: String
    let services: AppServices

    private enum Phase: Equatable {
        case idle, creating, ready(URL), failed(String)
    }

    @State private var phase = Phase.idle
    @State private var note = ""
    @State private var key = String.idempotencyKey()
    @State private var didCopy = false
    @State private var share: ShareItem?

    static let maxNote = 140

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: fen, orientation: orientation, size: RCBoardTokens.miniMax)
                Text(verbatim: subtitle).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
            switch phase {
            case .idle, .creating, .failed:
                RCTextArea("Find what I missed", text: $note, limit: Self.maxNote)
                    .accessibilityLabel("Note, optional")
                if case .failed(let message) = phase { RCBanner(message, kind: .bad, style: .note) }
                RCButton("Create Link", icon: .share, size: .large, fills: true, isLoading: phase == .creating, loadingTitle: "Creating Link…") { create() }
            case .ready(let link):
                Text(verbatim: Self.short(link)).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text).textSelection(.enabled)
                RCButton(didCopy ? "Link Copied" : "Copy Link", icon: didCopy ? .selected : .copyLink, size: .large, fills: true) { copy(link) }
                RCButton("Share…", icon: .share, kind: .secondary, size: .large, fills: true) {
                    share = ShareItem(link: link, text: "A position from my game on Replay Chess")
                }
            }
            Text("Anyone with the link can see this position. You can stop sharing it at any time.")
                .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        }
        .shareSheet($share)
    }

    private func create() {
        phase = .creating
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            do throws(APIError) {
                let shared = try await services.api.value(
                    .sharePosition(NewSharedPosition(.game(ref: ref, ply: ply + 1), note: text.isEmpty ? nil : text), key: key))
                guard let link = URL(string: shared.url) else { return phase = .failed(Self.other) }
                phase = .ready(link)
                services.analytics.capture("position_shared", ["source": .string("review")])
            } catch {
                phase = .failed(Self.message(error))
            }
        }
    }

    private func copy(_ link: URL) {
        Pasteboard.copy(link.absoluteString)
        didCopy = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            didCopy = false
        }
    }

    private static let other = "Couldn’t create the link. Try again."

    static func message(_ error: APIError) -> String {
        if error.isConnectivity { return "You’re offline. Try again when you’re back." }
        switch error.code {
        case .conflict: return "You can share this position after the game ends."
        case .validationFailed, .illegalPosition: return "This position can’t be shared."
        case .rateLimited: return "You’ve shared 20 positions today. Try again tomorrow."
        default: return other
        }
    }

    static func short(_ link: URL) -> String { link.absoluteString.replacing(/^https?:\/\//, with: "") }
}

enum Pasteboard {
    @MainActor static func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #endif
    }
}
