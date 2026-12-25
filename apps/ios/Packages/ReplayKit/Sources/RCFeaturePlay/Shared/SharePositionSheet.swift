import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// What the sheet shares.
struct PositionToShare: Hashable {
    var source: NewSharedPosition.Source
    var fen: String
    var side: Side
    var title: String
    var note: String
}

@MainActor @Observable
final class SharePositionModel {
    static let noteLimit = 140

    var note = ""
    private(set) var link: URL?
    private(set) var isCreating = false
    private(set) var problem: String?
    private(set) var justCopied = false
    let position: PositionToShare
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let paywall: @MainActor (PaywallReason) -> Void
    @ObservationIgnored private var keys = IntentKey()

    /// `paywall`: closes the sheet and opens the paywall.
    init(_ position: PositionToShare, services: AppServices, paywall: @escaping @MainActor (PaywallReason) -> Void) {
        self.position = position
        self.services = services
        self.paywall = paywall
    }

    func create() {
        guard !isCreating, link == nil else { return }
        isCreating = true
        problem = nil
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = NewSharedPosition(position.source, note: text.isEmpty ? nil : text)
        Task {
            defer { isCreating = false }
            do throws(APIError) {
                let shared = try await services.api.value(.sharePosition(body, key: keys.key(for: body)))
                keys.finish()
                link = URL(string: shared.url) ?? services.config.webURL("/s/\(shared.code)")
                services.analytics.capture("position_shared", ["from": "play_hub"])
            } catch {
                if let reason = error.paywallReason { return paywall(reason) }
                problem = Self.problem(error)
            }
        }
    }

    static func problem(_ error: APIError) -> String {
        switch error.reason ?? "" {
        case "live_game": "You can share this position after the game ends."
        case "illegal_position": "This position can’t be shared."
        case "share_daily_limit": "You’ve shared 20 positions today. Try again tomorrow."
        default:
            error.isConnectivity ? "Couldn’t create the link. Check your connection and try again."
                : error.status == 429 ? "Too many links at once. Wait a minute and try again." : "Couldn’t create the link. Try again."
        }
    }

    func copied() {
        justCopied = true
        services.haptics.play(.valueStep)
        announce("Link copied to the clipboard.")
        Task {
            try? await Task.sleep(for: .seconds(2))
            justCopied = false
        }
    }
}

/// "Share This Position": a note, then a link anybody can open (docs/native/analysis/10 §6.2).
struct SharePositionSheet: View {
    let position: PositionToShare
    let paywall: @MainActor (PaywallReason) -> Void

    var body: some View {
        ScreenModel { services, _ in SharePositionModel(position, services: services, paywall: paywall) } content: { SharePositionForm(model: $0) }
    }
}

private struct SharePositionForm: View {
    @Bindable var model: SharePositionModel
    @State private var isSharing = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: model.position.fen, orientation: model.position.side, size: 96)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: model.position.title).rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                    Text(verbatim: model.position.note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
            if let link = model.link {
                LinkField(url: link, justCopied: model.justCopied, copied: model.copied)
                RCButton("Share…", icon: .share, size: .large, fills: true) { isSharing = true }
                    .rcShareSheet(isPresented: $isSharing, text: "\(model.position.title) on ReplayChess", url: link)
            } else {
                RCField("Note (optional)", hint: "Links and contact details are removed.") {
                    RCTextArea("Find what I missed", text: $model.note, limit: SharePositionModel.noteLimit)
                }
                RCButton(
                    "Create Link", size: .large, fills: true, isLoading: model.isCreating, loadingTitle: HubCopy.creatingLink,
                    action: model.create)
            }
            if let problem = model.problem { RCBanner(problem, kind: .bad) }
            Text("Anyone with the link can see this position. You can stop sharing it at any time.")
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).fixedSize(horizontal: false, vertical: true)
        }
    }
}
