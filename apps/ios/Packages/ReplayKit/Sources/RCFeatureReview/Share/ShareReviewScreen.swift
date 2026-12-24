import RCBoard
import RCData
import RCDesign
import SwiftUI

struct ShareReviewScreen: View {
    private let services: AppServices
    @State private var model: ShareReviewModel
    @State private var copied: Copied?
    @State private var share: ShareItem?
    @State private var isSaving = false
    @State private var isCopyingPGN = false
    @State private var asksToStop = false
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts

    private enum Copied { case link, pgn }

    init(ref: String, services: AppServices) {
        self.services = services
        _model = State(initialValue: ShareReviewModel(ref: ref, api: services.api))
    }

    var body: some View {
        VStack(spacing: 0) {
            RCTopBar(.back(label: "Back") { navigator.pop() }, title: "Share Analysis") {}
            switch model.phase {
            case .loading: skeleton
            case .ready: if let preview = model.preview { content(preview) }
            case .notDone:
                page(
                    RCEmptyState(
                        "The Analysis Isn’t Ready Yet", message: "You can share the review when every move is graded.", icon: .shareReview,
                        primary: .init("Back to the Review") { navigator.pop() }))
            case .missing:
                page(
                    RCEmptyState(
                        "We Couldn’t Find That Review", message: "The link may be wrong, or this game isn’t one of yours.", art: .error404,
                        primary: .init("Back to My Games") { navigator.switchTab(.review); navigator.popToRoot() }))
            case .locked(let reason): page(MembersOnly(reason: reason).padding(RCSpacing.screenMargin))
            case .failed(let error):
                page(
                    RCErrorState(
                        "Couldn’t Load This Page", message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side.",
                        art: error.isConnectivity ? .offline : .error500
                    ) { await model.load() })
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
        .task { await model.load() }
        .shareSheet($share)
        .rcDialog(
            isPresented: $asksToStop, title: "Stop Sharing This Link?", message: "Anyone who opens it afterwards sees an expired page.",
            confirm: "Stop Sharing"
        ) { Task { await model.stop() } }
    }

    private func page(_ content: some View) -> some View {
        ScrollView { content.frame(maxWidth: .infinity) }.scrollBounceBehavior(.basedOnSize)
    }

    private func content(_ preview: SharePreview) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text("Share this review").rcTextStyle(RCType.title).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    Text(ShareReviewText.explainer).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                }
                SharePreviewCard(preview: preview)
                status
                RCSwitchRow(
                    "Show My Username", isOn: Binding(get: { model.showsUsername }, set: { next in Task { await model.setShowsUsername(next) } })
                )
                .disabled(model.isChanging || model.link == .creating)
                .overlay(alignment: .top) { RCRule() }
                .overlay(alignment: .bottom) { RCRule() }
                rows
            }
            .padding(RCSpacing.screenMargin)
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            primary
                .frame(maxWidth: 640 - RCSpacing.screenMargin * 2)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s8)
                .frame(maxWidth: .infinity)
                .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
                .overlay(alignment: .top) { RCRule() }
                .rcToastInset(RCSize.reviewBar)
        }
    }

    @ViewBuilder private var status: some View {
        switch model.link {
        case .none, .creating: Text(ShareReviewText.idle).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
        case .revoked: RCBanner(ShareReviewText.revoked, kind: .info, style: .note)
        case .failed(let message): RCBanner(message, kind: .bad, style: .note)
        case .live(let link):
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: link.url.replacing(/^https?:\/\//, with: "")).rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
                    .textSelection(.enabled)
                    .accessibilityLabel("Share link")
                    .accessibilityValue(link.url)
                Text(verbatim: ShareReviewText.expiry(link)).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            .padding(RCSpacing.s12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
        }
        if let problem = model.problem { RCBanner(problem, kind: .bad, style: .note) }
    }

    private var rows: some View {
        RCStack {
            if let link = model.live {
                RCRow("Share…", icon: .share) { if let url = URL(string: link.url) { share = ShareItem(link: url, text: ShareReviewText.message) } }
                RCRow("Download Image", subtitle: "1200 × 630 PNG", icon: .download, action: saveImage) { if isSaving { RCSpinner() } }
            }
            RCRow(copied == .pgn ? "PGN Copied" : "Copy PGN with Comments", icon: copied == .pgn ? .selected : .copy, action: copyPGN) {
                if isCopyingPGN { RCSpinner() }
            }
            if model.live != nil {
                RCRow("Stop Sharing This Link", icon: .remove, action: { asksToStop = true }) { if model.isChanging { RCSpinner() } }
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline).allowsHitTesting(false) }
    }

    @ViewBuilder private var primary: some View {
        if let link = model.live {
            RCButton(copied == .link ? "Link Copied" : "Copy Link", icon: copied == .link ? .selected : .copyLink, size: .large, fills: true) {
                Pasteboard.copy(link.url)
                show(.link)
            }
        } else {
            RCButton(
                model.link == .revoked ? "Create a New Link" : "Create Link", icon: .shareReview, size: .large, fills: true, isLoading: model.link == .creating,
                loadingTitle: "Creating Link…"
            ) { Task { if await model.create(from: .reviewMenu) { services.analytics.capture("review_shared", ["source": .string("review")]) } } }
        }
    }

    private func show(_ what: Copied) {
        copied = what
        AccessibilityNotification.Announcement(what == .link ? "Link copied" : "PGN copied").post()
        Task {
            try? await Task.sleep(for: .seconds(2))
            if copied == what { copied = nil }
        }
    }

    private func copyPGN() {
        guard !isCopyingPGN else { return }
        isCopyingPGN = true
        Task {
            defer { isCopyingPGN = false }
            do throws(APIError) {
                Pasteboard.copy(try await model.pgn())
                show(.pgn)
            } catch { toasts?.show("Couldn’t copy the PGN. Try again.", kind: .error) }
        }
    }

    private func saveImage() {
        guard !isSaving, let code = model.live?.code else { return }
        isSaving = true
        Task {
            defer { isSaving = false }
            do {
                share = ShareItem(file: try SharedFiles.write(try await model.image(), named: "replaychess-review-\(code).png", services: services))
            } catch { toasts?.show("Couldn’t download the image. Try again.", kind: .error) }
        }
    }

    private var skeleton: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                RCSkeleton(width: 220, height: 28)
                RCSkeleton(height: 180)
                RCSkeleton(height: 48)
                RCSkeleton(height: 48)
                Spacer()
            }
            .padding(RCSpacing.screenMargin)
        }
        .accessibilityLabel("Loading…")
    }
}

/// The picture that goes with the link: the board on the left, the game on the right, 1.91 to 1. With large text the words
/// move below the board.
struct SharePreviewCard: View {
    let preview: SharePreview
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Group {
            if textSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    picture
                    words
                }
            } else {
                HStack(alignment: .top, spacing: RCSpacing.s12) {
                    picture.frame(maxWidth: 200)
                    words.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(RCSpacing.s12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Preview of the shared page")
        .accessibilityValue([preview.title, preview.meta, preview.boardLabel, preview.caption ?? ""].joined(separator: ". "))
    }

    private var picture: some View { RCBoardPicture(preview.board, look: .mini, label: nil).aspectRatio(1, contentMode: .fit) }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            Text("Game review").rcTextStyle(RCType.tag).foregroundStyle(RCColor.textSoft)
            Text(verbatim: preview.title).rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
            Text(verbatim: preview.meta).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            if let accuracy = preview.accuracy {
                Text(verbatim: "Accuracy \(accuracy)").rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.text)
            }
            if let caption = preview.caption { RCMoveProse(caption, style: RCType.ui).foregroundStyle(RCColor.text) }
        }
    }
}
