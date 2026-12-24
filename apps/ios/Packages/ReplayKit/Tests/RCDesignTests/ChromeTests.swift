import SwiftUI
import Testing

@testable import RCDesign

@Suite("Chrome")
struct ChromeTests {
    @Test(arguments: [
        ("knightowl_88", "K"), ("Test Pool", "TP"), ("  ada   lovelace byron ", "AL"), ("_x 9y", "X9"), ("", "?"), ("--", "?"),
    ])
    func initials(name: String, expected: String) { #expect(rcInitials(name) == expected) }

    @Test("a later value wins, a missing one keeps the earlier")
    func merge() {
        var items = TopBarItems()
        items.title = "Bank"
        items.backLabel = "Train"
        var next = TopBarItems()
        next.title = "Mistake Bank"
        items.merge(next)
        #expect(items.title == "Mistake Bank")
        #expect(items.backLabel == "Train")
    }

    @Test("the fonts of the package load")
    func fonts() { #expect(RCFonts.register()) }
}
