import RCChess
import RCDesign
import SwiftUI

#if os(iOS)
import UIKit

/// The layers of `BoardStage` in a UIKit view, with the touches and the 64 elements of VoiceOver.
struct BoardCanvas: UIViewRepresentable {
    let controller: BoardController
    let model: BoardModel
    let style: BoardStyle
    let look: BoardLook
    let onEvent: (BoardEvent) -> Void
    let onHaptic: (RCHaptic) -> Void

    @Environment(\.rcReduceMotion) private var reduceMotion

    func makeUIView(context: Context) -> BoardUIView { BoardUIView(controller: controller) }

    func updateUIView(_ view: BoardUIView, context: Context) {
        controller.onEvent = onEvent
        controller.onHaptic = onHaptic
        view.reduceMotion = reduceMotion
        controller.update(model: model, style: style, look: look)
        view.takeKeys()
        view.boardChanged()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: BoardUIView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: RCBoardTokens.miniMax, height: RCBoardTokens.miniMax))
    }
}

final class BoardUIView: UIView, UIGestureRecognizerDelegate {
    let controller: BoardController
    var reduceMotion = false { didSet { if reduceMotion != oldValue { look() } } }
    private var elements: [BoardSquareElement] = []
    private var elementsOrientation: Side?

    init(controller: BoardController) {
        self.controller = controller
        super.init(frame: .zero)
        layer.addSublayer(controller.stage.root)
        let touch = BoardTouchRecognizer(board: self)
        touch.delegate = self
        addGestureRecognizer(touch)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self, UITraitDisplayScale.self]) {
            (view: Self, _: UITraitCollection) in view.look()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("BoardUIView is made in code") }

    override func layoutSubviews() {
        super.layoutSubviews()
        look()
    }

    private func look() {
        controller.update(
            surroundings: BoardSurroundings(
                size: bounds.size, scale: max(traitCollection.displayScale, 1), isDark: traitCollection.userInterfaceStyle == .dark,
                highContrast: traitCollection.accessibilityContrast == .high, reduceMotion: reduceMotion))
    }

    func boardChanged() {
        guard UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning, !elements.isEmpty else { return }
        if elementsOrientation != controller.model.orientation {
            elements = []
            UIAccessibility.post(notification: .layoutChanged, argument: nil)
        }
    }

    // MARK: Keyboard

    /// UIKit takes the keys: the focus of SwiftUI never comes to a view like this one.
    override var canBecomeFirstResponder: Bool { controller.model.input != .none }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        isWaitingForKeys = window != nil
        takeKeys()
    }

    private var isWaitingForKeys = false

    /// Once, when the board comes on screen and can be played on. Later a touch brings the keys back, so that a text field
    /// beside the board keeps them while the game goes on.
    ///
    /// Always in the next turn of the main loop: a first responder that changes while SwiftUI updates its views makes the
    /// graph of SwiftUI ask itself for ever, and the app stands still.
    func takeKeys() {
        guard isWaitingForKeys, canBecomeFirstResponder else { return }
        isWaitingForKeys = false
        DispatchQueue.main.async { [weak self] in
            guard let self, window != nil else { return }
            isWaitingForKeys = !(canBecomeFirstResponder && becomeFirstResponder())
        }
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned { controller.hideFocus() }
        return resigned
    }

    private static let steps: [(String, BoardDirection)] = [
        (UIKeyCommand.inputUpArrow, .up), (UIKeyCommand.inputDownArrow, .down), (UIKeyCommand.inputLeftArrow, .left),
        (UIKeyCommand.inputRightArrow, .right), (UIKeyCommand.inputHome, .rowStart), (UIKeyCommand.inputEnd, .rowEnd),
    ]

    /// Asked again at each key, so it has only what the board can use now.
    override var keyCommands: [UIKeyCommand]? {
        guard canBecomeFirstResponder else { return nil }
        var inputs = controller.canCancel ? [UIKeyCommand.inputEscape] : []
        if controller.promotion != nil {
            inputs += BoardMove.promotions.map { String($0.rawValue) }
        } else {
            inputs += Self.steps.map(\.0)
        }
        return inputs.map { input in
            let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(press))
            // The arrows would move the focus of the system or scroll.
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
    }

    @objc private func press(_ command: UIKeyCommand) {
        guard let input = command.input else { return }
        if let step = Self.steps.first(where: { $0.0 == input }) {
            _ = controller.key(.step(step.1))
        } else if input == UIKeyCommand.inputEscape {
            _ = controller.key(.cancel)
        } else if let kind = PieceKind(rawValue: input) {
            _ = controller.key(.promote(kind))
        }
    }

    /// Return and Space, once for each press: a key command would not find every Return key and would repeat.
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let codes = presses.compactMap { $0.key?.keyCode }
        let isActivation = codes.contains { [.keyboardReturnOrEnter, .keypadEnter, .keyboardSpacebar].contains($0) }
        guard isActivation, canBecomeFirstResponder, controller.key(.activate) else { return super.pressesBegan(presses, with: event) }
    }

    // MARK: Touches

    /// Inside something that scrolls a finger that lands may be about to scroll.
    var isInScrollView: Bool {
        var view = superview
        while let current = view {
            if let scroll = current as? UIScrollView, scroll.isScrollEnabled, scroll.contentSize.height > scroll.bounds.height + 1 {
                return true
            }
            view = current.superview
        }
        return false
    }

    func gestureRecognizer(_ own: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        other is UIPanGestureRecognizer && controller.wantsDrag(at: own.location(in: self))
    }

    // MARK: VoiceOver

    override var isAccessibilityElement: Bool {
        get { false }
        set {}
    }

    override var accessibilityContainerType: UIAccessibilityContainerType {
        get { .semanticGroup }
        set {}
    }

    override var accessibilityElements: [Any]? {
        get {
            let orientation = controller.model.orientation
            if elements.isEmpty || elementsOrientation != orientation {
                elementsOrientation = orientation
                elements = (0..<64).compactMap { i in
                    Square(column: i % 8, row: i / 8, orientation: orientation).map { BoardSquareElement($0, in: self) }
                }
            }
            return elements
        }
        set {}
    }

    /// Two rotors: one jumps between the pieces the person can move, one between the legal targets.
    override var accessibilityCustomRotors: [UIAccessibilityCustomRotor]? {
        get {
            [
                rotor("Your pieces") { [controller] in controller.isPlayable($0) },
                rotor("Legal moves") { [controller] in controller.isTarget($0) },
            ]
        }
        set {}
    }

    private func rotor(_ name: String, where matches: @escaping (Square) -> Bool) -> UIAccessibilityCustomRotor {
        UIAccessibilityCustomRotor(name: name) { [weak self] search in
            guard let self, let all = accessibilityElements as? [BoardSquareElement] else { return nil }
            let now = (search.currentItem.targetElement as? BoardSquareElement).flatMap { current in all.firstIndex { $0 === current } }
            let next =
                search.searchDirection == .next
                ? all[((now ?? -1) + 1)...].first { matches($0.square) }
                : all[..<(now ?? all.count)].last { matches($0.square) }
            return next.map { UIAccessibilityCustomRotorItemResult(targetElement: $0, targetRange: nil) }
        }
    }
}

/// One square for VoiceOver, Voice Control and Switch Control. It asks the board each time, so it is never out of date.
private final class BoardSquareElement: UIAccessibilityElement {
    let square: Square
    private weak var board: BoardUIView?

    init(_ square: Square, in board: BoardUIView) {
        self.square = square
        self.board = board
        super.init(accessibilityContainer: board)
        accessibilityIdentifier = "square-\(square.name)"
    }

    override var accessibilityLabel: String? {
        get { board?.controller.label(of: square) }
        set {}
    }

    override var accessibilityValue: String? {
        get { board?.controller.value(of: square) }
        set {}
    }

    override var accessibilityTraits: UIAccessibilityTraits {
        get {
            guard let controller = board?.controller, controller.model.input != .none else { return .staticText }
            return controller.selection?.square == square ? [.button, .selected] : .button
        }
        set {}
    }

    override var accessibilityFrameInContainerSpace: CGRect {
        get { board?.controller.stage.frame(of: square) ?? .zero }
        set {}
    }

    override func accessibilityActivate() -> Bool {
        guard let controller = board?.controller, controller.model.input != .none else { return false }
        controller.activate(square)
        return true
    }
}

/// One finger: taps, drags of a piece and drawn arrows. It takes the touch from a scroll view only when it holds a piece.
private final class BoardTouchRecognizer: UIGestureRecognizer {
    private unowned let board: BoardUIView
    private var touch: UITouch?

    init(board: BoardUIView) {
        self.board = board
        super.init(target: nil, action: nil)
        delaysTouchesEnded = false
        cancelsTouchesInView = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard touch == nil, let first = touches.first else {
            for extra in touches { ignore(extra, for: event) }
            return
        }
        touch = first
        if board.canBecomeFirstResponder { board.becomeFirstResponder() }
        board.controller.touchDown(at: first.location(in: board), playsNow: !board.isInScrollView)
        // Drawing starts without a movement, so the state is also looked at when the finger moves.
        if board.controller.isTouchOver { finish(.failed) }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        board.controller.touchMoved(to: touch.location(in: board))
        if board.controller.ownsTouch {
            state = state == .possible ? .began : .changed
        } else if board.controller.isTouchOver {
            finish(.failed)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        board.controller.touchUp(at: touch.location(in: board))
        finish(.ended)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch, touches.contains(touch) else { return }
        finish(.cancelled)
    }

    private func finish(_ end: State) {
        touch = nil
        state = state == .possible && end == .cancelled ? .failed : end
    }

    override func reset() {
        super.reset()
        touch = nil
        board.controller.touchCancelled()
    }
}
#else

/// The package is only built for macOS to test it: there the board is a picture.
struct BoardCanvas: View {
    let controller: BoardController
    let model: BoardModel
    let style: BoardStyle
    let look: BoardLook
    let onEvent: (BoardEvent) -> Void
    let onHaptic: (RCHaptic) -> Void

    var body: some View { RCBoardPicture(model, look: look, label: "Board") }
}
#endif
