import XCTest

/// Not tests of the app: scripts/screenshot.sh turns the device with them, because `simctl` cannot and an iPad does not
/// let an app turn itself. The device stays as it is left.
@MainActor
final class DeviceTool: XCTestCase {
    func testLandscape() { XCUIDevice.shared.orientation = .landscapeLeft }
    func testPortrait() { XCUIDevice.shared.orientation = .portrait }
}
