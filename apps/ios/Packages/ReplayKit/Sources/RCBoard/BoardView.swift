import RCChess
import RCDesign
import SwiftUI

private struct BoardStyleKey: EnvironmentKey {
    static let defaultValue = BoardStyle()
}

extension EnvironmentValues {
    /// The person's board settings. The app sets it once at the root.
    public var boardStyle: BoardStyle {
        get { self[BoardStyleKey.self] }
        set { self[BoardStyleKey.self] = newValue }
    }
}

extension View {
    public func boardStyle(_ style: BoardStyle) -> some View { environment(\.boardStyle, style) }
}

/// The chess board. It shows a `BoardModel` and reports what the person does; the feature decides what happens next.
///
///     RCBoardView(model) { event in
///         if case .move(let move) = event { game.play(move) }
///     }
///
/// It is always square and takes the width it is given (up to 760 in play and 600 in review on a tablet, set by the
/// screen). Colours and habits come from `\.boardStyle`, haptics go to `\.rcHaptic`.
public struct RCBoardView: View {
    private let model: BoardModel
    private let look: BoardLook
    private let label: String?
    private let onEvent: (BoardEvent) -> Void

    @Environment(\.boardStyle) private var style
    @Environment(\.rcHaptic) private var haptic
    @Environment(\.displayScale) private var scale
    @State private var controller = BoardController()
    @FocusState private var isFocused: Bool

    /// `label`: what VoiceOver says for the whole board; nil makes "Board. You are White." or "Board. You are watching.".
    public init(
        _ model: BoardModel, look: BoardLook = .live, label: String? = nil, onEvent: @escaping (BoardEvent) -> Void = { _ in }
    ) {
        self.model = model
        self.look = look
        self.label = label
        self.onEvent = onEvent
    }

    public var body: some View {
        if BoardPlacement.isValid(fen: model.fen) {
            canvas
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let promotion = controller.promotion {
                        GeometryReader { proxy in
                            PromotionPicker(
                                promotion: promotion, orientation: model.orientation,
                                layout: BoardLayout(size: proxy.size, scale: scale, look: look, style: style),
                                pick: controller.promote, cancel: controller.cancelPromotion)
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(label ?? spokenLabel)
                .accessibilityIdentifier("board")
                // In a stack the board takes the full width before anything flexible beside it gets a share of the height;
                // bars and text keep their own height.
                .layoutPriority(1)
        } else {
            BoardUnavailable()
        }
    }

    private var canvas: some View {
        BoardCanvas(
            controller: controller, model: model, style: style, look: look, onEvent: onEvent, onHaptic: { haptic($0) },
            onTouch: { if model.input != .none { isFocused = true } }
        )
        .focusable(model.input != .none, interactions: .edit)
        .focused($isFocused)
        .focusEffectDisabled()
        .onKeyPress(phases: [.down, .repeat]) { press in
            guard let key = BoardController.Key(press, promoting: controller.promotion != nil) else { return .ignored }
            return controller.key(key) ? .handled : .ignored
        }
        .onChange(of: isFocused) { if !isFocused { controller.hideFocus() } }
        .onAppear { if model.input != .none { isFocused = true } }
    }

    private var spokenLabel: String {
        switch model.input {
        case .move(let side, _), .premove(let side, _): "Board. You are \(side.name)."
        case .locked: "Board. You are \(model.orientation.name). Moves are locked."
        case .none: "Board. You are watching."
        }
    }
}

/// Where a board would be when the position cannot be read (`05` §8.10).
struct BoardUnavailable: View {
    var body: some View {
        RCColor.fill
            .aspectRatio(1, contentMode: .fit)
            .overlay {
                Text("Board unavailable").rcTextStyle(RCType.caption, capped: true).foregroundStyle(RCColor.textSoft)
                    .multilineTextAlignment(.center).minimumScaleFactor(0.5).padding(RCSpacing.s4)
            }
            .accessibilityElement(children: .combine)
    }
}

extension BoardController.Key {
    init?(_ press: KeyPress, promoting: Bool) {
        switch press.key {
        case .upArrow: self = .step(.up)
        case .downArrow: self = .step(.down)
        case .leftArrow: self = .step(.left)
        case .rightArrow: self = .step(.right)
        case .home: self = .step(.rowStart)
        case .end: self = .step(.rowEnd)
        case .return, .space: self = .activate
        case .escape: self = .cancel
        default:
            guard promoting, let kind = PieceKind(rawValue: press.characters.lowercased()), BoardMove.promotions.contains(kind)
            else { return nil }
            self = .promote(kind)
        }
    }
}
