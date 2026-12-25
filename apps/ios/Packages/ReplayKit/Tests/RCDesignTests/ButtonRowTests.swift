import SwiftUI
import Testing

@testable import RCDesign

@Suite("Buttons that belong together")
struct ButtonRowTests {
    @Test("equal widths while the longest title fits, then as much as each needs, then below each other")
    func widths() {
        #expect(RCButtonRow.widths([60, 90, 50], in: 316, spacing: 8) == [100, 100, 100])
        #expect(RCButtonRow.widths([60, 100.4, 50], in: 316, spacing: 8) == [100, 100, 100])
        #expect(RCButtonRow.widths([60, 120, 60], in: 316, spacing: 8) == [80, 140, 80])
        #expect(RCButtonRow.widths([110, 120, 90], in: 316, spacing: 8) == nil)
        #expect(RCButtonRow.widths([400], in: 316, spacing: 8) == nil)
        #expect(RCButtonRow.widths([], in: 316, spacing: 8) == [])
        // One main button takes the room that is left.
        let room = 2 * (RCSpacing.buttonPaddingSecondary - RCSpacing.s6)
        #expect(RCButtonRow.widths([100, 80], in: 308, spacing: 8, main: 0) == [220 - room, 80 + room])
        #expect(RCButtonRow.widths([60, 180], in: 308, spacing: 8, main: 1) == [60 + room, 240 - room])
        #expect(RCButtonRow.widths([200, 90], in: 308, spacing: 8, main: 0) == [205, 95])
        #expect(RCButtonRow.widths([200, 120], in: 308, spacing: 8, main: 0) == nil)
        #expect(RCButtonRow.widths([100], in: 308, spacing: 8, main: 0) == [308])
        #expect(RCButtonRow.widths([], in: 308, spacing: 8, main: 0) == [])
    }

    @Test("the actions go below the words when little is left for the words")
    func words() {
        func rest(_ words: CGFloat, _ actions: CGFloat, share: CGFloat) -> CGFloat? {
            ActionLineLayout.wordsWidth(words, actions: actions, in: 380, spacing: 10, share: share)
        }
        #expect(rest(300, 170, share: 0.45) == 200)
        #expect(rest(300, 220, share: 0.45) == nil)
        // Words that fit on one line stay beside their button at every size.
        #expect(rest(140, 220, share: 0.45) == 150)
        #expect(rest(200, 170, share: 1) == 200)
        #expect(rest(201, 170, share: 1) == nil)
        #expect(rest(900, 0, share: 1) == 380)
    }

    @MainActor @Test("tiles of large words: two in a row, then one")
    func tiles() {
        #expect([DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility2, .accessibility3, .accessibility5].map { RCStatGrid.columns(3, at: $0) } == [3, 3, 2, 2, 1, 1])
        #expect(RCStatGrid.columns(1, at: .accessibility1) == 1)
    }

    #if os(iOS)
    @MainActor private final class Box { var parts: [String: CGRect] = [:] }

    /// What a view measures and where its parts are, at a text size.
    @MainActor
    private func frames(_ size: DynamicTypeSize, width: CGFloat, _ view: (@escaping (String, CGRect) -> Void) -> some View) -> (size: CGSize, parts: [String: CGRect]) {
        let box = Box()
        let host = UIHostingController(
            rootView: view { box.parts[$0] = $1 }.frame(width: width).fixedSize(horizontal: false, vertical: true)
                .coordinateSpace(.named("test")).dynamicTypeSize(size))
        host.safeAreaRegions = []
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 2000))
        window.rootViewController = host
        window.isHidden = false
        window.layoutIfNeeded()
        RunLoop.main.run(until: .now + 0.1)
        return (host.sizeThatFits(in: CGSize(width: width, height: 2000)), box.parts)
    }

    @MainActor @Test("real buttons: one row on a phone, a column at the largest text size", arguments: [343.0, 370.0])
    func realButtons(width: Double) {
        func row(_ size: DynamicTypeSize) -> [CGRect] {
            let parts = frames(size, width: width) { note in
                RCButtonRow {
                    ForEach(["Rematch", "New Game", "Share"], id: \.self) { title in
                        RCButton(title, kind: .control, fills: true) {}
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("test")) } action: { note(title, $0) }
                    }
                }
            }.parts
            return ["Rematch", "New Game", "Share"].compactMap { parts[$0] }
        }
        let small = row(.large)
        #expect(small.count == 3)
        #expect(Set(small.map(\.minY)) == [0])
        #expect(small.allSatisfy { abs($0.width - (width - 16) / 3) < 1 && $0.height == 44 })
        // Beside words the row chooses its width: the titles do not touch their borders.
        let alone = frames(.large, width: width) { note in
            VStack {
                RCButton("Accept", fills: true) {}.fixedSize().onGeometryChange(for: CGRect.self) { $0.frame(in: .named("test")) } action: { note("button", $0) }
                RCButtonRow { RCButton("Accept", fills: true) {}.onGeometryChange(for: CGRect.self) { $0.frame(in: .named("test")) } action: { note("row", $0) } }.fixedSize()
            }
        }.parts
        #expect(abs((alone["row"]?.width ?? 0) - (alone["button"]?.width ?? 0) - 8) < 0.5)
        let large = row(.accessibility5)
        #expect(large.count == 3)
        #expect(large.allSatisfy { $0.minX == 0 && abs($0.width - width) < 1 })
        #expect(zip(large, large.dropFirst()).allSatisfy { $0.maxY + 7 < $1.minY })
    }

    @MainActor @Test("segments stand below each other rather than cut a word")
    func segments() {
        func height(_ options: [String], _ size: DynamicTypeSize) -> CGFloat {
            frames(size, width: 300) { _ in RCSegmented(options, selection: .constant(options[0])) { $0 } }.size.height
        }
        #expect(height(["White", "Random", "Black"], .large) == 44)
        // Fixed chrome: stops at 1.3 times.
        #expect(height(["White", "Random", "Black"], .accessibility5) == 44)
        #expect(height(["Against the clock", "Without a clock", "By correspondence"], .accessibility5) >= 132)
    }

    @MainActor @Test("a chip wider than the row gets the height for its second line")
    func flow() {
        let words = "A name that is much longer than one row of this narrow place"
        let one = frames(.large, width: 200) { _ in RCFlow { RCButton("Go") {} } }.size.height
        let two = frames(.large, width: 200) { _ in RCFlow { RCButton(words) {} } }.size.height
        #expect(two > one + 10)
    }
    #endif
}
