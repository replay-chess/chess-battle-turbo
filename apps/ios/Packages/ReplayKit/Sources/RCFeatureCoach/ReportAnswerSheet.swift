import RCData
import RCDesign
import SwiftUI

/// "Report This Answer": on every answer of the coach (ARCHITECTURE R16, R35).
struct ReportAnswerSheet: View {
    let ref: String
    let api: any APIClientProtocol
    let onSent: @MainActor () -> Void

    @State private var reason: Report.CoachReason?
    @State private var note = ""
    @State private var isSending = false
    @State private var hasFailed = false
    @State private var key = String.idempotencyKey()

    static func title(_ reason: Report.CoachReason) -> String {
        switch reason {
        case .offensive: "Offensive or harmful"
        case .wrong: "Wrong move or evaluation"
        case .other: "Something else"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text("Tell us what is wrong with it. A person reads every report.").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            RCStack {
                ForEach(Report.CoachReason.allCases, id: \.self) { choice in
                    RCMenuRow(Self.title(choice), isOn: reason == choice) { reason = choice }
                }
            }
            RCTextArea("Anything else (optional)", text: $note, limit: 300)
            if hasFailed { RCBanner("Couldn’t send the report. Try again.", kind: .bad, style: .note) }
            RCButton("Send Report", size: .large, fills: true, isLoading: isSending) { send() }.disabled(reason == nil)
        }
    }

    private func send() {
        guard let reason else { return }
        isSending = true
        hasFailed = false
        Task {
            defer { isSending = false }
            let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
            do {
                _ = try await api.value(.report(.coachAnswer(ref: ref, reason, note: text.isEmpty ? nil : text), key: key))
                onSent()
            } catch {
                hasFailed = true
            }
        }
    }
}
