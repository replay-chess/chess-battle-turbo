import RCData
import RCDesign
import SwiftUI

/// `.report(_)`: the one report sheet of the app (compliance U2, U4, C15).
struct ReportSheet: View {
    @State private var form: ReportForm
    @State private var isSending = false
    @State private var problem: String?
    @State private var isSent = false
    @State private var isBlocking = false
    /// Nil while it is not known; then no "Block" is offered.
    @State private var isBlocked: Bool?
    @State private var games: [PlayerRelation.HeadToHead.Game] = []
    @State private var key = String.idempotencyKey()

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.dynamicTypeSize) private var textSize

    init(target: ReportTarget) { _form = State(initialValue: ReportForm(target: target)) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                Text(verbatim: isSent ? "Report Sent" : form.title).rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                if services.session.me == nil { signedOut } else if isSent { thanks } else { fields }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, RCSpacing.s20)
            .padding(.top, RCSpacing.s24)
            .padding(.bottom, RCSpacing.s24)
        }
        .scrollDismissesKeyboard(.interactively)
        .presentationDetents(textSize.isAccessibilitySize ? [.large] : [.fraction(0.72), .large])
        .onChange(of: form) { key = .idempotencyKey() }
        .task { await loadRelation() }
    }

    // MARK: - The form

    @ViewBuilder private var fields: some View {
        if let subject = form.subject { Text(verbatim: subject).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft) }
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: "Reason").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                .padding(.bottom, RCSpacing.fieldGap)
            ForEach(form.reasons, id: \.self) { reason in
                RCRadioRow(reason.title, isOn: form.reason == reason.id) { form.reason = reason.id }
            }
        }
        if form.takesGame, !games.isEmpty {
            RCField("Game (optional)") {
                RCSelect([nil] + games.map { Optional($0.gameRef) }, selection: $form.game) { ref in
                    guard let ref, let game = games.first(where: { $0.gameRef == ref }) else { return "No game" }
                    return "Your game of \(ProfileText.day(game.playedAt))"
                }
            }
        }
        RCField("Note (optional)") { RCTextArea("What happened?", text: $form.note, limit: ReportForm.noteLimit) }
        if let problem { RCBanner(problem, kind: .bad) }
        VStack(spacing: RCSpacing.s8) {
            RCButton("Send Report", size: .large, fills: true, isLoading: isSending, loadingTitle: "Sending…") { Task { await send() } }
            RCButton("Cancel", kind: .secondary, size: .large, fills: true) { navigator.dismiss() }
        }
    }

    // MARK: - After it

    @ViewBuilder private var thanks: some View {
        Text(verbatim: "Thanks. We review every report.").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
        if let player = form.player, isBlocked == false {
            Text(verbatim: "You can also block \(player.name). They can't challenge you or be paired with you, and they aren't told.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            RCButton("Block \(player.name)", kind: .dangerOutline, size: .large, fills: true, isLoading: isBlocking, loadingTitle: "Blocking…") {
                Task { await block(player) }
            }
        }
        RCButton("Done", size: .large, fills: true) { navigator.dismiss() }
    }

    @ViewBuilder private var signedOut: some View {
        Text(verbatim: "Sign in to send a report from the app, or write to us and we look into it.").rcTextStyle(RCType.body)
            .foregroundStyle(RCColor.text)
        RCButton("Write to hello@playchess.tech", icon: .mail, size: .large, fills: true) {
            navigator.openSystemURL(URL(string: "mailto:hello@playchess.tech?subject=Report")!)
        }
        RCButton("Sign In", kind: .secondary, size: .large, fills: true) {
            navigator.dismiss()
            navigator.present(.signIn)
        }
    }

    // MARK: - Work

    private func loadRelation() async {
        guard let player = form.player, services.session.me != nil else { return }
        guard let relation = try? await services.api.value(.playerRelation(player.username)) else { return }
        isBlocked = relation.blocked
        if case .player = form.target { games = Array((relation.h2h?.recent ?? []).prefix(10)) }
    }

    private func send() async {
        guard !isSending else { return }
        isSending = true
        problem = nil
        do {
            _ = try await services.api.value(.report(form.report, key: key))
            isSent = true
        } catch {
            if error.code != .cancelled { problem = ReportForm.problem(error) }
        }
        isSending = false
    }

    private func block(_ player: (username: String, name: String)) async {
        guard !isBlocking else { return }
        isBlocking = true
        defer { isBlocking = false }
        do {
            _ = try await services.api.value(.block(player.username))
            isBlocked = true
            navigator.dismiss()
            toasts?.show("\(player.name) blocked. They can't challenge you or be paired with you.", kind: .success)
        } catch {
            problem = nil
            toasts?.show("Couldn't update the block. Try again.", kind: .error)
        }
    }
}
