import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The board's settings that make sense in the middle of a game (PL14). Each change is on the board at once.
struct BoardSheet: View {
    let isClockRunning: Bool
    @Environment(\.services) private var services
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let board = services.prefs.value.board
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s24) {
                if isClockRunning {
                    RCBanner("Your clock is running.", kind: .warn, style: .note).padding(.horizontal, RCSpacing.sheetPadding)
                }
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    label("Theme")
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s8), count: textSize.isAccessibilitySize ? 1 : 2), spacing: RCSpacing.s8) {
                        ForEach(BoardPreferences.Theme.allCases, id: \.self) { theme in
                            if let id = RCBoardThemeID(rawValue: theme.rawValue) {
                                RCSwatch(id.theme.label, isOn: board.theme == theme) { change { $0.theme = theme } } preview: { RCThemePreview(id) }
                            }
                        }
                    }
                    .padding(.horizontal, RCSpacing.sheetPadding)
                }
                RCRowGroup("Display") {
                    RCSwitchRow("Coordinates", isOn: Binding { board.coords != .off } set: { isOn in change { $0.coords = isOn ? .inside : .off } })
                    RCSwitchRow("Highlight last move", isOn: binding(\.lastMove))
                    RCSwitchRow("Show legal moves", isOn: binding(\.legalMoves))
                }
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    label("Moving pieces")
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        RCSegmented([BoardPreferences.Input.both, .drag, .click], selection: Binding { board.input } set: { input in change { $0.input = input } }) {
                            switch $0 {
                            case .both: "Drag or Tap"
                            case .drag: "Drag"
                            case .click: "Tap"
                            }
                        }
                    }
                    .padding(.horizontal, RCSpacing.sheetPadding)
                    RCSwitchRow(
                        "Premoves", note: "Timed games against people only",
                        isOn: Binding { board.premove != .off } set: { isOn in change { $0.premove = isOn ? .one : .off } })
                }
                Text(verbatim: "More settings are in Settings after your game.").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                    .padding(.horizontal, RCSpacing.sheetPadding)
            }
            .padding(.vertical, RCSpacing.s8)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private func label(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).padding(.horizontal, RCSpacing.sheetPadding)
            .accessibilityAddTraits(.isHeader)
    }

    private func change(_ change: (inout BoardPreferences) -> Void) { services.prefs.update { change(&$0.board) } }

    private func binding(_ path: WritableKeyPath<BoardPreferences, Bool>) -> Binding<Bool> {
        Binding { services.prefs.value.board[keyPath: path] } set: { value in change { $0[keyPath: path] = value } }
    }
}
