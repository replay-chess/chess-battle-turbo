import SwiftUI

extension View {
    /// A finger that slides along a line: a slider, a graph. It has the touch when it taps or moves sideways, with
    /// `rests` also when it stays in one place; when it moves up or down, the page scrolls. A SwiftUI drag that starts at once
    /// takes the scrolling away.
    func rcSideTouch(
        rests: Bool = false, onTouch: @escaping @MainActor (CGFloat) -> Void, onEnd: @escaping @MainActor () -> Void = {}
    ) -> some View {
        #if os(iOS)
        overlay { RCSideTouch(rests: rests, onTouch: onTouch, onEnd: onEnd) }
        #else
        contentShape(.rect).gesture(DragGesture(minimumDistance: 0).onChanged { onTouch($0.location.x) }.onEnded { _ in onEnd() })
        #endif
    }
}

#if os(iOS)
private struct RCSideTouch: UIViewRepresentable {
    let rests: Bool
    let onTouch: @MainActor (CGFloat) -> Void
    let onEnd: @MainActor () -> Void

    func makeUIView(context: Context) -> Surface { Surface(rests: rests) }

    func updateUIView(_ surface: Surface, context: Context) {
        surface.onTouch = onTouch
        surface.onEnd = onEnd
        surface.isUserInteractionEnabled = context.environment.isEnabled
    }

    final class Surface: UIView, UIGestureRecognizerDelegate {
        var onTouch: @MainActor (CGFloat) -> Void = { _ in }
        var onEnd: @MainActor () -> Void = {}

        init(rests: Bool) {
            super.init(frame: .zero)
            isAccessibilityElement = false
            let pan = UIPanGestureRecognizer(target: self, action: #selector(follow))
            pan.maximumNumberOfTouches = 1
            pan.delegate = self
            addGestureRecognizer(pan)
            addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(follow)))
            if rests {
                let rest = UILongPressGestureRecognizer(target: self, action: #selector(follow))
                rest.minimumPressDuration = 0.25
                addGestureRecognizer(rest)
            }
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("Not from a nib") }

        override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            // A view is asked for the recognizers of the views around it too: the scroll view's pan is not ours to stop.
            guard let pan = recognizer as? UIPanGestureRecognizer, pan.view === self else { return true }
            let speed = pan.velocity(in: self)
            return abs(speed.x) > abs(speed.y)
        }

        @objc private func follow(_ recognizer: UIGestureRecognizer) {
            switch recognizer.state {
            case .began, .changed: onTouch(recognizer.location(in: self).x)
            case .ended:
                onTouch(recognizer.location(in: self).x)
                onEnd()
            case .cancelled, .failed: onEnd()
            default: break
            }
        }
    }
}
#endif
