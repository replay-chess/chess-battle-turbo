import RCData
import RCDesign
import SwiftUI

/// This version is too old for the server (ARCHITECTURE R10).
struct UpdateScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var isAsking = false

    var body: some View {
        SystemPage {
            SystemArt(art: .update)
            Text("Update ReplayChess to Keep Playing").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text("This version is too old for our servers. The update takes a minute, and your games, reviews and mistakes stay as they are.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if let store = services.system.updateRequired?.storeURL {
                RCButton("Open the App Store", trailingIcon: .externalLink, size: .large) { navigator.openSystemURL(store) }
            } else {
                Text("Open the App Store, search for ReplayChess and press Update.").rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
            }
            // The store's update replaces the app; this is for a limit that was lowered again.
            RCButton("Check Again", kind: .text, isLoading: isAsking) {
                isAsking = true
                Task {
                    await services.system.refresh()
                    isAsking = false
                }
            }
            Text(verbatim: "ReplayChess \(services.config.version) (\(services.config.build))")
                .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        }
    }
}

extension UpdateRequirement {
    var storeURL: URL? { storeUrl.flatMap(URL.init(string:)).flatMap { ["https", "itms-apps"].contains($0.scheme) ? $0 : nil } }
}
