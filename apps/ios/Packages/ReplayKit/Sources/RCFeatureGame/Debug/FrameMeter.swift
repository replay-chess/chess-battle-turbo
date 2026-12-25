#if DEBUG && os(iOS)
    import RCDesign
    import SwiftUI

    /// Counts late frames while a UI test drags pieces (`-RCFrames`). Its words are only for the test: they are not drawn.
    struct FrameMeter: ViewModifier {
        static let isOn = ProcessInfo.processInfo.arguments.contains("-RCFrames")
        @State private var log = FrameLog()

        func body(content: Content) -> some View {
            content.overlay(alignment: .topLeading) {
                Text(verbatim: log.report).opacity(0.02).font(.caption2).allowsHitTesting(false).accessibilityIdentifier("frames")
            }
            .onAppear { log.start() }
            .onDisappear { log.stop() }
        }
    }

    @MainActor @Observable
    private final class FrameLog: NSObject {
        /// "frames 1200, late 3, worst 24, hz 60" since the screen came. Written every half second.
        private(set) var report = "frames 0"
        @ObservationIgnored private var link: CADisplayLink?
        @ObservationIgnored private var frames = 0
        @ObservationIgnored private var late = 0
        @ObservationIgnored private var worst = 0.0
        @ObservationIgnored private var last = 0.0
        @ObservationIgnored private var told = 0.0

        func start() {
            let link = CADisplayLink(target: self, selector: #selector(tick))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            self.link = link
        }

        func stop() { link?.invalidate() }

        @objc private func tick(_ link: CADisplayLink) {
            defer { last = link.timestamp }
            guard last > 0 else { return }
            let gap = link.timestamp - last
            frames += 1
            if gap > link.duration * 1.5 { late += 1 }
            worst = max(worst, gap * 1000)
            guard link.timestamp - told > 0.5 else { return }
            told = link.timestamp
            report = "frames \(frames), late \(late), worst \(Int(worst)), hz \(Int((1 / max(link.duration, 0.001)).rounded()))"
            worst = 0
        }
    }
#endif
