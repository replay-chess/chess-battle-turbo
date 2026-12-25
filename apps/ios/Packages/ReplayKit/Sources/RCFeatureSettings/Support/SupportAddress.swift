import Foundation
import RCData
import RCDesign
import SwiftUI

/// Where a person writes to us (compliance U4).
enum SupportAddress {
    static let mail = "hello@playchess.tech"

    static func url(subject: String? = nil) -> URL {
        var parts = URLComponents(string: "mailto:\(mail)")!
        if let subject { parts.queryItems = [URLQueryItem(name: "subject", value: subject)] }
        return parts.url!
    }
}

/// The address as a link that opens the mail app. A device without mail can still copy it.
struct SupportMailLink: View {
    var subject: String?
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts

    var body: some View {
        Button {
            navigator.openSystemURL(SupportAddress.url(subject: subject))
        } label: {
            // A line may end after the @ only.
            Text(verbatim: SupportAddress.mail.replacingOccurrences(of: "@", with: "@\u{200B}")).rcTextStyle(RCType.body).underline().foregroundStyle(RCColor.text)
                .frame(minHeight: RCSize.touchTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("Copy Address") {
                #if os(iOS)
                UIPasteboard.general.string = SupportAddress.mail
                #endif
                toasts?.show("Address copied", kind: .success)
            }
        }
        .accessibilityLabel("Write to \(SupportAddress.mail)")
        .accessibilityAddTraits(.isLink)
    }
}
