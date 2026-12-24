import RCData
import SwiftUI

/// The keyboard: ⌘1 to ⌘5 for the tabs, ⌘[ back, ⌘, for Settings. An iPad lists them in its menu bar and while ⌘ is held.
struct ShellCommands: Commands {
    let app: AppModel

    var body: some Commands {
        let navigator = app.navigator
        // Not over a sheet, and never out of a game by accident.
        let isFree = navigator.root == .main && navigator.modals.isEmpty && !navigator.isShowingGame
        CommandGroup(replacing: .appSettings) {
            Button("Settings") { navigator.push(.settings()) }.keyboardShortcut(",").disabled(!isFree)
        }
        CommandMenu("Go") {
            ForEach(Array(AppTab.allCases.enumerated()), id: \.element) { i, tab in
                Button(tab.title) { navigator.tapTab(tab) }.keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
            }
            .disabled(!isFree)
            Divider()
            Button("Back") { navigator.pop() }.keyboardShortcut("[").disabled(!isFree)
        }
    }
}
