import RCChess
import RCDesign
import SwiftUI

/// Queen, rook, bishop, knight and Cancel in a column on the pawn's file (`05` §8.8).
struct PromotionPicker: View {
    let promotion: BoardController.Promotion
    let orientation: Side
    let layout: BoardLayout
    let pick: (PieceKind) -> Void
    let cancel: () -> Void

    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var isOpen = false
    @AccessibilityFocusState private var firstIsFocused: Bool

    var body: some View {
        let target = layout.box(promotion.to, orientation: orientation)
        let opensUp = target.minY > 0
        // Never smaller than a finger, also on the smallest board.
        let side = max(target.width, RCSize.touchTarget)
        let x = min(max(target.midX - side / 2, 0), layout.frame.width - side)
        ZStack(alignment: opensUp ? .bottomLeading : .topLeading) {
            backdrop
                .contentShape(.rect)
                .onTapGesture(perform: cancel)
                .accessibilityHidden(true)
            VStack(spacing: 0) {
                if opensUp { cancelRow(side) }
                ForEach(opensUp ? BoardMove.promotions.reversed() : BoardMove.promotions, id: \.self) { kind in
                    choice(kind, side)
                        .overlay(alignment: opensUp ? .top : .bottom) { divider }
                }
                if !opensUp { cancelRow(side) }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .rcShadow(.promotion)
            .fixedSize()
            .scaleEffect(isOpen || reduceMotion ? 1 : RCMotion.promotionPicker.fromScale, anchor: opensUp ? .bottom : .top)
            .opacity(isOpen ? 1 : 0)
            .offset(x: x)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Choose a promotion piece")
            .accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape, cancel)
        }
        .frame(width: layout.frame.width, height: layout.frame.height)
        .offset(x: layout.frame.minX, y: layout.frame.minY)
        .onAppear {
            withAnimation(RCMotion.promotionPicker.animation(reduceMotion: reduceMotion)) { isOpen = true }
            firstIsFocused = true
        }
    }

    private var backdrop: Color { RCBoardTokens.promotionBackdrop.color }

    private var divider: some View { RCColor.border.frame(height: RCStroke.hairline) }

    private func choice(_ kind: PieceKind, _ side: CGFloat) -> some View {
        Button {
            pick(kind)
        } label: {
            Piece(promotion.side, kind).picture.image
                .frame(width: side * RCBoardTokens.promotionPieceScale, height: side * RCBoardTokens.promotionPieceScale)
                .frame(width: side, height: side)
                .overlay {
                    if kind == .queen { Rectangle().strokeBorder(RCColor.accent, lineWidth: RCStroke.rule) }
                }
        }
        .buttonStyle(PickerButtonStyle())
        .accessibilityLabel("Promote to \(kind.name)")
        .accessibilityIdentifier("promote-\(kind.name)")
        .modifier(FirstFocus(isFirst: kind == .queen, focus: $firstIsFocused))
    }

    private func cancelRow(_ side: CGFloat) -> some View {
        Button(action: cancel) {
            VStack(spacing: RCSpacing.s2) {
                RCIcon.close.view(size: RCSize.iconControl)
                Text("Cancel").font(RCType.tabLabel.fixedFont()).lineLimit(1).fixedSize()
            }
            .foregroundStyle(RCColor.textSoft)
            .frame(width: side, height: RCBoardTokens.promotionCancel)
        }
        .buttonStyle(PickerButtonStyle())
        .accessibilityIdentifier("promote-cancel")
    }
}

private struct PickerButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? RCColor.fill : RCColor.surface, ignoresSafeAreaEdges: [])
            .contentShape(.rect)
    }
}

private struct FirstFocus: ViewModifier {
    let isFirst: Bool
    let focus: AccessibilityFocusState<Bool>.Binding

    func body(content: Content) -> some View {
        if isFirst { content.accessibilityFocused(focus) } else { content }
    }
}
